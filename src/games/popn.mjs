import fs from "node:fs";
import path from "node:path";
import { classifyKonamiResponse } from "../core/classify.mjs";
import {
  decodeHtml,
  ensureDir,
  nowJst,
  randDelay,
  readJson,
  resolveDataRoot,
  sleep,
  snapshotName,
  stripTags,
  writeJsonAtomic,
} from "../core/html.mjs";
import { absUrl, hubUrl } from "../core/sites.mjs";

export const GAME = "popn";
export const PARSER_VERSION = "2.2.0";

export const DIFFS = ["BATTLE", "LIGHT", "NORMAL", "HYPER", "EX"];

export function songMetaKey(title, genre = "") {
  return `${String(genre || "").trim()}\t${String(title || "").trim()}`;
}

export function parseIndex(rawHtml) {
  const html = decodeHtml(rawHtml);
  const name = html.match(/◆プレーヤー名<\/p>\s*<div>([^<]+)<\/div>/i);
  const id = html.match(/◆ポプともID<\/p>\s*<div>([^<]+)<\/div>/i);
  const pclass = html.match(
    /◆ポップンクラス<\/p>\s*<div[^>]*>[\s\S]*?<br\s*\/?>\s*([0-9.]+)/i,
  );
  const modeCounts = [
    ...html.matchAll(/<p class=["']m_[a-z0-9_]+["'][^>]*>[^<]*<\/p>\s*<div>(\d+)<\/div>/gi),
  ].map((m) => Number(m[1]));
  const play_count = modeCounts.length > 0 ? modeCounts.reduce((a, b) => a + b, 0) : null;
  return {
    player_name: name ? name[1].trim() : null,
    player_id: id ? id[1].trim() : null,
    popn_class: pclass ? Number(pclass[1]) : null,
    play_count,
  };
}

function extractMuRows(html) {
  const rows = [];
  for (const m of html.matchAll(
    /<li>\s*<div>\s*<a href="[^"]*mu_detail\.html\?no=([^"&]+)[^"]*">([^<]+)<\/a>([\s\S]*?)<\/li>/gi,
  )) {
    const music_no = decodeURIComponent(m[1]);
    const title = m[2].trim();
    const rest = m[3];
    const firstDivEnd = rest.indexOf("</div>");
    const musicMetaHtml = firstDivEnd >= 0 ? rest.slice(0, firstDivEnd) : "";
    const cellsHtml = firstDivEnd >= 0 ? rest.slice(firstDivEnd + 6) : rest;
    const ps = [...musicMetaHtml.matchAll(/<p[^>]*>([^<]*)<\/p>/gi)].map((x) => x[1].trim());
    rows.push({
      music_no,
      title,
      genre: ps[0] || null,
      artist: ps[1] || null,
      cellsHtml,
    });
  }
  return rows;
}

export function extractSongsFromMuHtml(rawHtml) {
  return extractMuRows(decodeHtml(rawHtml)).map(({ music_no, title, genre, artist }) => ({
    music_no,
    title,
    genre,
    artist,
  }));
}

export function parseMuPage(rawHtml, warnings = []) {
  const html = decodeHtml(rawHtml);
  const charts = [];
  for (const row of extractMuRows(html)) {
    const diffCells = [...row.cellsHtml.matchAll(/<div>(<img[\s\S]*?)<\/div>/gi)].map((x) => x[1]);
    for (let i = 0; i < Math.min(DIFFS.length, diffCells.length); i++) {
      const cell = diffCells[i];
      const medalM = cell.match(/medal\/(meda_[a-z0-9_]+)\.(?:png|gif)/i);
      const rankM = cell.match(/medal\/(rank_[a-z0-9_]+)\.(?:png|gif)/i);
      const scoreM = cell.match(/<p>([^<]*)<\/p>/i);
      const rawScore = scoreM ? scoreM[1].trim() : "";
      const score =
        rawScore === "-" || rawScore === "" ? null : Number(rawScore.replace(/,/g, ""));
      const medal = medalM ? medalM[1] : null;
      const rank = rankM ? rankM[1] : null;
      if (score == null && (!medal || medal === "meda_none")) continue;
      charts.push({
        title: row.title,
        genre: row.genre,
        artist: row.artist,
        music_no: row.music_no,
        difficulty: DIFFS[i],
        level: null,
        score: Number.isFinite(score) ? score : null,
        lamp: medal || "UNKNOWN",
        rank,
        medal,
        ex_score: null,
      });
    }
  }
  if (charts.length === 0) warnings.push("popn: no charts parsed from page");
  return charts;
}

function extractTopLevelDivs(html) {
  const divs = [];
  let depth = 0;
  let start = -1;
  for (const m of html.matchAll(/<\/?div\b[^>]*>/gi)) {
    const tag = m[0];
    if (tag[1] === "/") {
      if (depth > 0) depth--;
      if (depth === 0 && start >= 0) {
        divs.push(html.slice(start, m.index));
        start = -1;
      }
    } else {
      if (depth === 0) start = m.index + tag.length;
      depth++;
    }
  }
  return divs;
}

function normalizeLvDiff(rawText) {
  const upper = rawText.trim().toUpperCase();
  if (upper === "EASY") return "LIGHT";
  if (upper.includes("でっか")) return "BATTLE";
  return upper;
}

/** Parse pop'n mu_lv.html rows into chart difficulty levels. */
export function parseMuLvPage(rawHtml, fallbackLevel = null) {
  const html = decodeHtml(rawHtml);
  const ulM = html.match(/<ul[^>]*class=["'][^"']*mu_list_lv_table[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
  if (!ulM) return { hasTable: false, rows: [] };
  const rows = [];
  for (const liM of ulM[1].matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/gi)) {
    if (/\bst_th\b/i.test(liM[1])) continue;
    const divs = extractTopLevelDivs(liM[2]);
    if (divs.length < 4) continue;
    const noM = divs[0].match(/mu_detail\.html\?no=([^"&]+)/i);
    const titleM = divs[0].match(/<a[^>]*>([^<]+)<\/a>/i);
    if (!titleM) continue;
    const ps = [...divs[0].matchAll(/<p[^>]*>([^<]*)<\/p>/gi)];
    const genre = ps[0]?.[1]?.trim() || null;
    const difficulty = normalizeLvDiff(stripTags(divs[1]));
    const lvNum = Number(stripTags(divs[2]));
    const level = Number.isFinite(lvNum) && lvNum > 0 ? lvNum : fallbackLevel;
    rows.push({
      music_no: noM ? decodeURIComponent(noM[1]) : null,
      title: titleM[1].trim(),
      genre,
      difficulty,
      level,
    });
  }
  return { hasTable: true, rows };
}

function loadMeta(metaPath) {
  if (!fs.existsSync(metaPath)) {
    return { schema_version: 1, bootstrapped: false, updated_at: null, songs: {}, unlisted: {} };
  }
  const doc = readJson(metaPath);
  return {
    schema_version: 1,
    bootstrapped: Boolean(doc.bootstrapped),
    updated_at: doc.updated_at || null,
    songs: doc.songs || {},
    unlisted: doc.unlisted || {},
  };
}

function saveMeta(metaPath, meta) {
  meta.schema_version = 1;
  meta.updated_at = nowJst();
  writeJsonAtomic(metaPath, meta);
}

function discoverMaxPage(html) {
  const sel = (html.match(/id=["']s_page["'][\s\S]*?<\/select>/i) || [""])[0];
  const optVals = [...sel.matchAll(/value=["'](\d+)["']/g)].map((m) => Number(m[1]));
  const linkVals = [...html.matchAll(/mu_(?:top|lv)\.html\?[^"']*page=(\d+)/gi)].map((m) =>
    Number(m[1]),
  );
  const all = [...optVals, ...linkVals].filter(Number.isFinite);
  return all.length ? Math.max(...all) : 0;
}

async function scanLevelsIntoMeta({
  lvUrl,
  indexUrl,
  version,
  fetchPage,
  sites,
  meta,
  metaPath,
  log,
}) {
  let pagesFetched = 0;
  let rowsMerged = 0;
  for (let lv = 1; lv <= 50; lv++) {
    for (let page = 0; ; page++) {
      await sleep(randDelay(350, 650));
      const url = `${lvUrl}?page=${page}&version=${encodeURIComponent(version)}&bemani=0&category=0&keyword=&lv=${lv}&sort=none&sort_type=none`;
      const res = await fetchPage(url, indexUrl);
      const check = classifyKonamiResponse(res, {
        requestedUrl: url,
        basicCourseDeny: sites.basic_course_deny,
        requirePlaydata: false,
      });
      if (!check.ok) {
        if (check.abortRun) saveMeta(metaPath, meta);
        return { ok: false, fatal: Boolean(check.abortRun), check, pagesFetched, rowsMerged };
      }
      pagesFetched++;
      const parsed = parseMuLvPage(res.html, lv);
      if (!parsed.hasTable || parsed.rows.length === 0) break;
      for (const r of parsed.rows) {
        const key = songMetaKey(r.title, r.genre);
        const prev = meta.songs[key] || { title: r.title, genre: r.genre, levels: {} };
        meta.songs[key] = {
          title: r.title,
          genre: r.genre ?? prev.genre ?? null,
          levels: { ...(prev.levels || {}), [r.difficulty]: r.level },
          updated_at: nowJst(),
        };
        if (meta.unlisted?.[key]) delete meta.unlisted[key];
        rowsMerged++;
      }
      const maxPage = discoverMaxPage(res.html);
      if (parsed.rows.length < 25 && page >= maxPage) break;
    }
    if (lv % 5 === 0) {
      saveMeta(metaPath, meta);
      log(
        JSON.stringify({
          game: GAME,
          step: "meta_progress",
          version,
          level: `${lv}/50`,
          songs_cached: Object.keys(meta.songs).length,
        }),
      );
    }
  }
  saveMeta(metaPath, meta);
  return { ok: true, pagesFetched, rowsMerged };
}

export async function fetchGame(ctx) {
  const {
    root,
    sites,
    outRoot,
    fetchPage,
    skipMeta = false,
    forceMeta = false,
    currentOnly = false,
    maxPages = null,
    log = console.error,
  } = ctx;
  const gameCfg = sites.games.popn;
  const started_at = nowJst();
  const snap = snapshotName(started_at);
  const snapDir = path.join(outRoot, GAME, "snapshots", snap);
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);

  const warnings = [];
  let pages_fetched = 0;
  const hub = hubUrl(sites, gameCfg);
  const indexUrl = absUrl(sites, gameCfg, gameCfg.paths.index);
  const muUrl = absUrl(sites, gameCfg, gameCfg.paths.mu_top);
  const versionParam = currentOnly || gameCfg.fetch?.all_versions === false
    ? gameCfg.version_label
    : "-1";

  const buildPageUrl = (p) =>
    `${muUrl}?page=${p}&version=${encodeURIComponent(versionParam)}&bemani=0&category=0&keyword=&sort=music&sort_type=up`;

  try {
    const idxRes = await fetchPage(indexUrl, hub);
    const idxCheck = classifyKonamiResponse(idxRes, {
      requestedUrl: indexUrl,
      basicCourseDeny: sites.basic_course_deny,
      requireBasicCourse: false,
    });
    if (!idxCheck.ok) {
      return {
        status: idxCheck.status,
        abortRun: idxCheck.abortRun,
        exitCode: idxCheck.exitCode,
        error: idxCheck.reason,
        hint: idxCheck.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "index.html"), idxRes.html);
    pages_fetched++;

    await sleep(randDelay());
    const firstUrl = buildPageUrl(0);
    const p0Res = await fetchPage(firstUrl, indexUrl);
    const p0Check = classifyKonamiResponse(p0Res, {
      requestedUrl: firstUrl,
      basicCourseDeny: sites.basic_course_deny,
    });
    if (!p0Check.ok) {
      return {
        status: p0Check.status,
        abortRun: p0Check.abortRun,
        exitCode: p0Check.exitCode,
        error: p0Check.reason,
        hint: p0Check.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "mu-000.html"), p0Res.html);
    pages_fetched++;

    let maxPage = discoverMaxPage(p0Res.html);
    if (maxPage === 0) warnings.push("no #s_page options; page 0 only");

    for (let p = 1; p <= maxPage; p++) {
      if (maxPages != null && p >= maxPages) break;
      await sleep(randDelay());
      const pageUrl = buildPageUrl(p);
      const res = await fetchPage(pageUrl, firstUrl);
      const check = classifyKonamiResponse(res, {
        requestedUrl: pageUrl,
        basicCourseDeny: sites.basic_course_deny,
      });
      if (!check.ok) {
        return {
          status: check.status,
          abortRun: check.abortRun,
          exitCode: check.exitCode,
          error: `mu_top page ${p}: ${check.reason}`,
          hint: check.hint,
          snapDir,
          started_at,
          pages_fetched,
          warnings,
        };
      }
      fs.writeFileSync(path.join(rawDir, `mu-${String(p).padStart(3, "0")}.html`), res.html);
      pages_fetched++;
      const discovered = discoverMaxPage(res.html);
      if (discovered > maxPage) maxPage = discovered;
    }

    let metaSummary = { bootstrapped: false, pages_scanned: 0, songs_cached: 0 };
    if (!skipMeta && maxPages == null) {
      const dataRoot = resolveDataRoot(root, outRoot);
      const metaPath = path.join(dataRoot, "popn", "chart-meta.json");
      const meta = loadMeta(metaPath);
      if (forceMeta) meta.unlisted = {};
      const muFiles = fs.readdirSync(rawDir).filter((f) => /^mu-\d+\.html$/.test(f)).sort();
      const seenSongs = new Map();
      for (const f of muFiles) {
        for (const s of extractSongsFromMuHtml(fs.readFileSync(path.join(rawDir, f), "utf8"))) {
          seenSongs.set(songMetaKey(s.title, s.genre), s);
        }
      }
      const isMissing = (s) => {
        const k = songMetaKey(s.title, s.genre);
        return !meta.songs[k]?.levels && !meta.unlisted?.[k];
      };
      const missing = [...seenSongs.values()].filter(isMissing);
      const lvUrl = absUrl(sites, gameCfg, gameCfg.paths?.mu_lv || "mu_lv.html");

      if (forceMeta || !meta.bootstrapped) {
        log(JSON.stringify({ game: GAME, step: "meta", mode: "full", version: versionParam }));
        const scanRes = await scanLevelsIntoMeta({
          lvUrl,
          indexUrl,
          version: versionParam,
          fetchPage,
          sites,
          meta,
          metaPath,
          log,
        });
        metaSummary.pages_scanned += scanRes.pagesFetched || 0;
        pages_fetched += scanRes.pagesFetched || 0;
        if (!scanRes.ok) {
          if (scanRes.fatal) {
            return {
              status: scanRes.check.status,
              abortRun: true,
              exitCode: scanRes.check.exitCode,
              error: `mu_lv: ${scanRes.check.reason}`,
              hint: scanRes.check.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          warnings.push(`mu_lv scan incomplete: ${scanRes.check.reason}`);
        } else if (versionParam === "-1") {
          meta.bootstrapped = true;
          for (const [k] of seenSongs) {
            if (!meta.songs[k]?.levels) meta.unlisted[k] = true;
          }
          saveMeta(metaPath, meta);
        }
      } else if (missing.length > 0) {
        log(
          JSON.stringify({
            game: GAME,
            step: "meta",
            mode: "incremental",
            missing: missing.length,
            version: gameCfg.version_label,
          }),
        );
        const curRes = await scanLevelsIntoMeta({
          lvUrl,
          indexUrl,
          version: gameCfg.version_label,
          fetchPage,
          sites,
          meta,
          metaPath,
          log,
        });
        metaSummary.pages_scanned += curRes.pagesFetched || 0;
        pages_fetched += curRes.pagesFetched || 0;
        if (!curRes.ok && curRes.fatal) {
          return {
            status: curRes.check.status,
            abortRun: true,
            exitCode: curRes.check.exitCode,
            error: `mu_lv current: ${curRes.check.reason}`,
            hint: curRes.check.hint,
            snapDir,
            started_at,
            pages_fetched,
            warnings,
          };
        }
        const stillMissing = missing.filter(isMissing);
        if (stillMissing.length > 0 && versionParam === "-1") {
          log(
            JSON.stringify({
              game: GAME,
              step: "meta",
              mode: "revival_fallback",
              still_missing: stillMissing.length,
            }),
          );
          const allRes = await scanLevelsIntoMeta({
            lvUrl,
            indexUrl,
            version: "-1",
            fetchPage,
            sites,
            meta,
            metaPath,
            log,
          });
          metaSummary.pages_scanned += allRes.pagesFetched || 0;
          pages_fetched += allRes.pagesFetched || 0;
          if (!allRes.ok && allRes.fatal) {
            return {
              status: allRes.check.status,
              abortRun: true,
              exitCode: allRes.check.exitCode,
              error: `mu_lv all: ${allRes.check.reason}`,
              hint: allRes.check.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          if (allRes.ok) {
            for (const s of stillMissing) {
              const k = songMetaKey(s.title, s.genre);
              if (!meta.songs[k]?.levels) meta.unlisted[k] = true;
            }
            saveMeta(metaPath, meta);
          }
        }
      }
      metaSummary.bootstrapped = Boolean(meta.bootstrapped);
      metaSummary.songs_cached = Object.keys(meta.songs).length;
    }

    writeJsonAtomic(path.join(snapDir, "fetch-meta.json"), {
      started_at,
      finished_at: nowJst(),
      pages_fetched,
      last_page: maxPage,
      version_filter: versionParam,
      meta: metaSummary,
      warnings,
      status: "raw_ok",
    });

    return {
      status: "ok",
      abortRun: false,
      exitCode: 0,
      snapDir,
      started_at,
      pages_fetched,
      warnings,
      meta: metaSummary,
    };
  } catch (err) {
    return {
      status: "failed",
      abortRun: false,
      exitCode: 1,
      error: String(err?.message || err),
      snapDir,
      started_at,
      pages_fetched,
      warnings,
    };
  }
}

function buildTitleLevelIndex(meta) {
  const byTitle = new Map();
  for (const entry of Object.values(meta?.songs || {})) {
    const t = String(entry?.title || "").trim();
    if (!t || !entry?.levels) continue;
    if (!byTitle.has(t)) byTitle.set(t, []);
    byTitle.get(t).push(entry.levels);
  }
  return byTitle;
}

function lookupChartLevel(meta, byTitle, title, genre, difficulty) {
  const exact = meta?.songs?.[songMetaKey(title, genre)]?.levels?.[difficulty];
  if (exact != null) return exact;
  const candidates = byTitle.get(String(title || "").trim());
  if (candidates && candidates.length === 1) {
    return candidates[0]?.[difficulty] ?? null;
  }
  return null;
}

export function parseSnapshot(snapDir, { root = null, outRoot = null, metaPath = null, fetchResult = null } = {}) {
  const rawDir = path.join(snapDir, "raw");
  const warnings = [...(fetchResult?.warnings || [])];
  const fetchMetaPath = path.join(snapDir, "fetch-meta.json");
  const fetchMeta = fs.existsSync(fetchMetaPath) ? readJson(fetchMetaPath) : null;
  const started_at = fetchResult?.started_at || fetchMeta?.started_at || nowJst();

  const dataRoot = resolveDataRoot(root, outRoot);
  const resolvedMetaPath =
    metaPath || (dataRoot ? path.join(dataRoot, "popn", "chart-meta.json") : null);
  const meta =
    resolvedMetaPath && fs.existsSync(resolvedMetaPath)
      ? readJson(resolvedMetaPath)
      : { songs: {} };
  const byTitle = buildTitleLevelIndex(meta);

  const indexPath = path.join(rawDir, "index.html");
  const profile = fs.existsSync(indexPath)
    ? parseIndex(fs.readFileSync(indexPath, "utf8"))
    : {};

  const files = fs.readdirSync(rawDir).filter((f) => /^mu-\d+\.html$/.test(f)).sort();
  const charts = [];
  for (const f of files) {
    charts.push(...parseMuPage(fs.readFileSync(path.join(rawDir, f), "utf8"), warnings));
  }

  // Dedupe by music_no|difficulty keeping highest score
  const map = new Map();
  for (const c of charts) {
    const k = `${c.music_no}|${c.difficulty}`;
    const prev = map.get(k);
    if (!prev || (c.score ?? -1) > (prev.score ?? -1)) map.set(k, c);
  }
  const deduped = [...map.values()].map((c) => {
    const lv = lookupChartLevel(meta, byTitle, c.title, c.genre, c.difficulty);
    return lv != null ? { ...c, level: lv } : c;
  });

  const charts_parsed = deduped.length;
  const charts_with_score = deduped.filter((c) => c.score && c.score > 0).length;
  const captured_at = nowJst();

  return {
    status: "ok",
    started_at,
    finished_at: captured_at,
    pages_fetched: fetchResult?.pages_fetched ?? (fs.existsSync(indexPath) ? 1 : 0) + files.length,
    charts_parsed,
    charts_with_score,
    parser_version: PARSER_VERSION,
    warnings: [...new Set(warnings)].slice(0, 50),
    meta: fetchResult?.meta || fetchMeta?.meta,
    scores: {
      game: GAME,
      player_id: profile.player_id || null,
      captured_at,
      parser_version: PARSER_VERSION,
      profile,
      charts: deduped,
    },
  };
}
