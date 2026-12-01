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

export const GAME = "jubeat";
export const PARSER_VERSION = "2.2.0";

export const DIFFS = ["BSC", "ADV", "EXT"];
const DETAIL_DIFF_BY_IMG = { 0: "BSC", 1: "ADV", 2: "EXT" };

export function parseIndex(rawHtml) {
  const html = decodeHtml(rawHtml);
  const name = html.match(/<p class=["']player_name[^"']*["'][^>]*>([^<]+)<\/p>/i);
  const id = html.match(/<p class=["']rival_id["'][^>]*>[\s\S]*?<span>([^<]+)<\/span>/i);
  const jub = html.match(/TOTAL jubility\s*<span>([0-9]+(?:\.[0-9]+)?)<\/span>/i);
  return {
    player_name: name ? name[1].trim() : null,
    player_id: id ? id[1].trim() : null,
    jubility: jub ? Number(jub[1]) : null,
  };
}

export function parseMusicPage(rawHtml, warnings = []) {
  const html = decodeHtml(rawHtml);
  const charts = [];
  for (const row of html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const block = row[1];
    const titleM =
      block.match(/music_detail\.html\?mid=(\d+)[^>]*>([^<]+)</i) ||
      block.match(/mid=(\d+)[\s\S]*?<span>\s*<a[^>]*>([^<]+)</i);
    if (!titleM) continue;
    const mid = titleM[1];
    const title = titleM[2].trim();

    const cells = [...block.matchAll(/<td>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    // Standard layout: [0]=jacket, [1]=title, [2]=BSC, [3]=ADV, [4]=EXT
    const diffCells = cells.length >= 5 ? cells.slice(2, 5) : cells.slice(-3);

    for (let i = 0; i < Math.min(DIFFS.length, diffCells.length); i++) {
      const cell = diffCells[i];
      const text = stripTags(cell);
      const scoreM = text.match(/\b(\d{1,7})\b/);
      const score = scoreM && text !== "-" ? Number(scoreM[1]) : null;
      const fcM = cell.match(/class=["']fc(\d+)["']/i);
      const fcCode = fcM ? Number(fcM[1]) : 0;
      const ratingM = cell.match(/rating_([a-z0-9_]+)\./i);
      const rating = ratingM ? ratingM[1].toLowerCase() : null;

      if (score == null && fcCode === 0 && (!rating || rating === "no" || rating === "not")) {
        continue;
      }

      let lamp = "NO PLAY";
      if (score === 1000000 || fcCode === 3 || rating === "8" || rating === "exc") {
        lamp = "EXCELLENT";
      } else if (fcCode === 1 || fcCode === 2) {
        lamp = "FULL COMBO";
      } else if (score != null) {
        lamp = score >= 700000 ? "CLEAR" : "FAILED";
      }

      charts.push({
        title,
        music_id: mid,
        difficulty: DIFFS[i],
        level: null,
        score,
        lamp,
        rating,
        music_rate: null,
        ex_score: null,
      });
    }
  }
  if (charts.length === 0) warnings.push("jubeat page: no charts parsed");
  return charts;
}

/** Parse per-difficulty level and MUSIC RATE from jubeat music_detail.html?mid=... */
export function parseDetail(rawHtml) {
  const html = decodeHtml(rawHtml);
  const charts = {};
  for (const tbl of html.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    const block = tbl[1];
    const difM = block.match(/msc_dif_txt_\d+_([012])\./i);
    if (!difM) continue;
    const diff = DETAIL_DIFF_BY_IMG[difM[1]];
    const lvM = block.match(/LEVEL\s*:\s*([0-9]+(?:\.[0-9]+)?)/i);
    const rateM = block.match(/MUSIC RATE<\/td>\s*<td[^>]*>\s*([0-9]+(?:\.[0-9]+)?)\s*%/i);
    const level = lvM ? Number(lvM[1]) : null;
    const music_rate = rateM ? Number(rateM[1]) : null;
    charts[diff] = {
      level: Number.isFinite(level) ? level : null,
      music_rate: Number.isFinite(music_rate) ? music_rate : null,
    };
  }
  return charts;
}

export function playedSongsFromSnap(snapDir) {
  const rawDir = path.join(snapDir, "raw");
  const files = fs
    .readdirSync(rawDir)
    .filter((f) => /^music-\d+\.html$/.test(f))
    .sort();
  const byId = new Map();
  for (const f of files) {
    for (const c of parseMusicPage(fs.readFileSync(path.join(rawDir, f), "utf8"))) {
      let song = byId.get(c.music_id);
      if (!song) {
        song = { music_id: c.music_id, title: c.title, scores: {} };
        byId.set(c.music_id, song);
      }
      const prev = song.scores[c.difficulty];
      if (prev === undefined || (c.score ?? -1) > (prev ?? -1)) {
        song.scores[c.difficulty] = c.score ?? null;
      }
    }
  }
  return [...byId.values()];
}

export function needsDetailFetch(song, cached, forceMeta = false) {
  if (forceMeta || !cached?.charts) return true;
  for (const [diff, sc] of Object.entries(song.scores || {})) {
    if ((cached.last_scores?.[diff] ?? null) !== (sc ?? null)) return true;
    if (!cached.charts[diff]) return true;
  }
  return false;
}

function loadMeta(metaPath) {
  if (!fs.existsSync(metaPath)) return { schema_version: 1, updated_at: null, songs: {} };
  return readJson(metaPath);
}

function saveMeta(metaPath, meta) {
  meta.schema_version = 1;
  meta.updated_at = nowJst();
  writeJsonAtomic(metaPath, meta);
}

function discoverMaxPage(html) {
  const pages = [...html.matchAll(/[?&]page=(\d+)/g)].map((m) => Number(m[1]));
  return pages.length ? Math.max(...pages) : 1;
}

export async function fetchGame(ctx) {
  const {
    root,
    sites,
    outRoot,
    fetchPage,
    skipMeta = false,
    forceMeta = false,
    maxPages = null,
    log = console.error,
  } = ctx;
  const gameCfg = sites.games.jubeat;
  const started_at = nowJst();
  const snap = snapshotName(started_at);
  const snapDir = path.join(outRoot, GAME, "snapshots", snap);
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);

  const warnings = [];
  let pages_fetched = 0;
  const hub = hubUrl(sites, gameCfg);
  const indexUrl = absUrl(sites, gameCfg, gameCfg.paths.index);
  const musicUrl = absUrl(sites, gameCfg, gameCfg.paths.music);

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
    const p1Url = `${musicUrl}?page=1`;
    const p1Res = await fetchPage(p1Url, indexUrl);
    const p1Check = classifyKonamiResponse(p1Res, {
      requestedUrl: p1Url,
      basicCourseDeny: sites.basic_course_deny,
    });
    if (!p1Check.ok) {
      return {
        status: p1Check.status,
        abortRun: p1Check.abortRun,
        exitCode: p1Check.exitCode,
        error: p1Check.reason,
        hint: p1Check.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "music-001.html"), p1Res.html);
    pages_fetched++;

    let maxPage = discoverMaxPage(p1Res.html);
    for (let p = 2; p <= maxPage; p++) {
      if (maxPages != null && p > maxPages) break;
      await sleep(randDelay());
      const pageUrl = `${musicUrl}?page=${p}`;
      const res = await fetchPage(pageUrl, musicUrl);
      const check = classifyKonamiResponse(res, {
        requestedUrl: pageUrl,
        basicCourseDeny: sites.basic_course_deny,
      });
      if (!check.ok) {
        return {
          status: check.status,
          abortRun: check.abortRun,
          exitCode: check.exitCode,
          error: `music page ${p}: ${check.reason}`,
          hint: check.hint,
          snapDir,
          started_at,
          pages_fetched,
          warnings,
        };
      }
      fs.writeFileSync(
        path.join(rawDir, `music-${String(p).padStart(3, "0")}.html`),
        res.html,
      );
      pages_fetched++;
      const discovered = discoverMaxPage(res.html);
      if (discovered > maxPage) maxPage = discovered;
    }

    let metaSummary = { fetched: 0, skipped_cached: 0, failed: 0 };
    if (!skipMeta) {
      const dataRoot = resolveDataRoot(root, outRoot);
      const metaPath = path.join(dataRoot, "jubeat", "chart-meta.json");
      const meta = loadMeta(metaPath);
      const songs = playedSongsFromSnap(snapDir);
      let todo = songs.filter((s) => needsDetailFetch(s, meta.songs[s.music_id], forceMeta));
      metaSummary.skipped_cached = songs.length - todo.length;
      if (maxPages != null) todo = todo.slice(0, maxPages);
      log(
        JSON.stringify({
          game: GAME,
          step: "meta",
          songs_in_snap: songs.length,
          already_cached: metaSummary.skipped_cached,
          to_fetch: todo.length,
        }),
      );

      const detailRel = gameCfg.paths?.music_detail || "music_detail.html?mid={mid}";
      for (let i = 0; i < todo.length; i++) {
        const song = todo[i];
        await sleep(randDelay());
        const detailUrl = absUrl(sites, gameCfg, detailRel, { mid: song.music_id });
        const dRes = await fetchPage(detailUrl, musicUrl);
        const dCheck = classifyKonamiResponse(dRes, {
          requestedUrl: detailUrl,
          basicCourseDeny: sites.basic_course_deny,
          requirePlaydata: false,
        });
        if (!dCheck.ok) {
          if (dCheck.abortRun) {
            saveMeta(metaPath, meta);
            return {
              status: dCheck.status,
              abortRun: true,
              exitCode: dCheck.exitCode,
              error: `detail ${song.music_id}: ${dCheck.reason}`,
              hint: dCheck.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          metaSummary.failed++;
          warnings.push(`detail fail ${song.music_id}: ${dCheck.reason}`);
          continue;
        }
        const charts = parseDetail(dRes.html);
        meta.songs[song.music_id] = {
          title: song.title,
          charts,
          last_scores: song.scores,
          fetched_at: nowJst(),
        };
        metaSummary.fetched++;
        if ((i + 1) % 10 === 0 || i === todo.length - 1) {
          saveMeta(metaPath, meta);
          log(
            JSON.stringify({
              game: GAME,
              step: "meta_progress",
              progress: `${i + 1}/${todo.length}`,
              ok: metaSummary.fetched,
              fail: metaSummary.failed,
            }),
          );
        }
      }
    }

    writeJsonAtomic(path.join(snapDir, "fetch-meta.json"), {
      started_at,
      finished_at: nowJst(),
      pages_fetched,
      last_page: maxPage,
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

export function parseSnapshot(snapDir, { root = null, outRoot = null, metaPath = null, fetchResult = null } = {}) {
  const rawDir = path.join(snapDir, "raw");
  const warnings = [...(fetchResult?.warnings || [])];
  const fetchMetaPath = path.join(snapDir, "fetch-meta.json");
  const fetchMeta = fs.existsSync(fetchMetaPath) ? readJson(fetchMetaPath) : null;
  const started_at = fetchResult?.started_at || fetchMeta?.started_at || nowJst();

  const dataRoot = resolveDataRoot(root, outRoot);
  const resolvedMetaPath =
    metaPath || (dataRoot ? path.join(dataRoot, "jubeat", "chart-meta.json") : null);
  const meta =
    resolvedMetaPath && fs.existsSync(resolvedMetaPath)
      ? readJson(resolvedMetaPath)
      : { songs: {} };

  const indexPath = path.join(rawDir, "index.html");
  const profile = fs.existsSync(indexPath)
    ? parseIndex(fs.readFileSync(indexPath, "utf8"))
    : {};

  const files = fs.readdirSync(rawDir).filter((f) => /^music-\d+\.html$/.test(f)).sort();
  const charts = [];
  for (const f of files) {
    charts.push(...parseMusicPage(fs.readFileSync(path.join(rawDir, f), "utf8"), warnings));
  }

  const map = new Map();
  for (const c of charts) {
    const k = `${c.music_id}|${c.difficulty}`;
    const prev = map.get(k);
    if (!prev || (c.score ?? -1) > (prev.score ?? -1)) map.set(k, c);
  }
  const deduped = [...map.values()].map((c) => {
    const cached = meta.songs?.[c.music_id]?.charts?.[c.difficulty];
    if (!cached) return c;
    return {
      ...c,
      level: cached.level ?? c.level,
      music_rate: cached.music_rate ?? c.music_rate,
    };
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
