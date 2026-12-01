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
  writeJsonAtomic,
} from "../core/html.mjs";
import { absUrl, hubUrl } from "../core/sites.mjs";

export const GAME = "ddr";
export const PARSER_VERSION = "2.2.0";

export const DIFF_FROM_NUM = {
  0: "BEGINNER",
  1: "BASIC",
  2: "DIFFICULT",
  3: "EXPERT",
  4: "CHALLENGE",
};

const NUM_FROM_DIFF = Object.fromEntries(
  Object.entries(DIFF_FROM_NUM).map(([num, name]) => [name, Number(num)]),
);

const DAN_NAMES = {
  1: "初段",
  2: "二段",
  3: "三段",
  4: "四段",
  5: "五段",
  6: "六段",
  7: "七段",
  8: "八段",
  9: "九段",
  10: "十段",
  11: "皆伝",
};

function parseFlareRank(html) {
  const m = html.match(/flare_([a-z0-9_+-]+)\.(?:png|gif)/i);
  return m && m[1] !== "none" && m[1] !== "nodisp" ? m[1].toLowerCase() : null;
}

export function parseIndex(rawHtml) {
  const html = decodeHtml(rawHtml);
  const name = html.match(
    /DANCER NAME<\/div>\s*<div class=["']status-data[^"']*["'][^>]*>([^<]+)<\/div>/i,
  );
  const code = html.match(
    /DDR-CODE<\/div>\s*<div class=["']status-data[^"']*["'][^>]*>([^<]+)<\/div>/i,
  );
  const play = html.match(
    /総プレー回数<\/div>\s*<div class=["']status-data[^"']*["'][^>]*>(\d+)\s*回?<\/div>/i,
  );
  const flares = [
    ...html.matchAll(/class=["']total-flare-skill-value[^"']*["'][^>]*>\s*(\d+)/gi),
  ].map((m) => Number(m[1]));

  return {
    player_name: name ? name[1].trim() : null,
    player_id: code ? code[1].trim() : null,
    play_count: play ? Number(play[1]) : null,
    flare_skill: flares.length > 0 ? flares[0] : null,
    flare_skill_dp: flares.length > 1 ? flares[1] : null,
  };
}

export function parseMusicList(rawHtml, style, warnings = []) {
  const html = decodeHtml(rawHtml);
  const charts = [];
  for (const card of html.matchAll(
    /<div class=["']music-card["']>([\s\S]*?)(?=<div class=["']music-card["']>|$)/gi,
  )) {
    const block = card[1];
    const titleM = block.match(/class=["']music-name["'][^>]*>\s*([^<]+)/i);
    const title = titleM ? titleM[1].trim() : null;
    const indexM = block.match(/music_detail\.html\?index=([^&"']+)/i);
    const index = indexM ? indexM[1] : null;
    if (!index) continue;

    for (const m of block.matchAll(
      /<div class=["']data["']>([\s\S]*?)(?=<div class=["']data["']>|<div class=["']rank |$)/gi,
    )) {
      const cell = m[1];
      const link = cell.match(
        /music_detail\.html\?index=([^&"']+)&style=(\d+)&difficulty=(\d+)/i,
      );
      if (!link) continue;
      const difficulty = DIFF_FROM_NUM[Number(link[3])] || `DIFF_${link[3]}`;
      const scoreText = (cell.match(/class=["']data_score["'][^>]*>\s*([^<]+)/i) || [, ""])[1]
        .trim()
        .replace(/,/g, "");
      const score = /^\d+$/.test(scoreText) ? Number(scoreText) : null;
      const rankM = cell.match(/rank_s_([a-z0-9_+-]+)\.png/i);
      const clearM = cell.match(/cl_([a-z0-9_+-]+)\.png/i);
      const rank = rankM && rankM[1] !== "none" && rankM[1] !== "nodisp" ? rankM[1] : null;
      const clear =
        clearM && clearM[1] !== "none" && clearM[1] !== "nodisp" ? clearM[1] : null;
      const flareSkillText = (
        cell.match(/class=["']data_flareskill["'][^>]*>\s*([^<]+)/i) || [, ""]
      )[1]
        .trim()
        .replace(/,/g, "");
      const flare_skill = /^\d+$/.test(flareSkillText) ? Number(flareSkillText) : null;
      const flare_rank = parseFlareRank(cell);

      let lamp = "NO PLAY";
      if (clear) lamp = clear.toUpperCase();
      else if (score != null) lamp = "PLAYED";

      charts.push({
        title: title || index,
        music_index: index,
        style,
        difficulty,
        level: null,
        score,
        lamp,
        rank,
        clear_kind: clear,
        flare_skill,
        flare_rank,
        ex_score: null,
      });
    }
  }
  if (!charts.length) warnings.push(`ddr ${style}: no music-card charts`);
  return charts;
}

/** Parse DDR flare_data_{single,double}.html into CLASSIC / WHITE / GOLD target buckets. */
export function parseFlareData(rawHtml, style) {
  const html = decodeHtml(rawHtml);
  const buckets = { classic: [], white: [], gold: [] };
  for (const cat of Object.keys(buckets)) {
    const tblM = html.match(
      new RegExp(`<table[^>]*class=["'][^"']*theme-${cat}[^"']*["'][^>]*>([\\s\\S]*?)<\\/table>`, "i"),
    );
    if (!tblM) continue;
    for (const rowM of tblM[1].matchAll(/<tr class=["']data["']>([\s\S]*?)<\/tr>/gi)) {
      const row = rowM[1];
      const link = row.match(/music_detail\.html\?index=([^&"']+)&style=(\d+)&difficulty=(\d+)/i);
      if (!link) continue;
      const titleM = row.match(/class=["']music-name["'][^>]*>\s*([^<]+)/i);
      const lvM = row.match(/class=["']level["'][^>]*>\s*Lv\.?\s*(\d+)/i);
      const skillM = row.match(/class=["']skill-value["'][^>]*>\s*([0-9,]+)/i);
      buckets[cat].push({
        title: titleM ? titleM[1].trim() : link[1],
        music_index: link[1],
        style,
        difficulty: DIFF_FROM_NUM[Number(link[3])] || `DIFF_${link[3]}`,
        level: lvM ? Number(lvM[1]) : null,
        flare_skill: skillM ? Number(skillM[1].replace(/,/g, "")) : null,
        flare_rank: parseFlareRank(row),
      });
    }
  }
  return buckets;
}

function discoverMaxOffset(html) {
  const offsets = [...html.matchAll(/[?&]offset=(\d+)/gi)].map((m) => Number(m[1]));
  return offsets.length ? Math.max(...offsets) : 0;
}

function highestClearedDan(sectionHtml) {
  let best = 0;
  for (const trM of sectionHtml.matchAll(/<tr class=["']data dan_rank_table["']>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...trM[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
    if (tds.length < 2) continue;
    const rankM = tds[0].match(/danrank_(\d+)\./i);
    if (!rankM) continue;
    const statusImgM = tds[1].match(/<img[^>]*src=["'][^"']*\/([^/"']+)\.(?:png|gif)/i);
    const statusImg = statusImgM ? statusImgM[1] : "";
    if (!statusImg || /(?:no_play|fail|none|nodisp)/i.test(statusImg)) continue;
    const num = Number(rankM[1]);
    if (Number.isFinite(num) && num > best) best = num;
  }
  return DAN_NAMES[best] || null;
}

/** Parse DDR SP/DP Dan Rank cleared status from eventdata/dan_rank_data.html. */
export function parseDanRank(rawHtml) {
  const html = decodeHtml(rawHtml);
  const parts = html.split(/midashi_danrank_double/i);
  const spDan = highestClearedDan(parts[0] || "");
  const dpDan = parts.length > 1 ? highestClearedDan(parts.slice(1).join("")) : null;
  return { dan_rank: spDan, dan_rank_dp: dpDan, danRank: spDan };
}

/**
 * Parse DDR music_detail.html for artist, play/clear counts, max combo, last played,
 * and authoritative chart levels across SP+DP from `.style-panel` level icons.
 */
export function parseMusicDetail(rawHtml) {
  const html = decodeHtml(rawHtml);
  const artistM = html.match(/class=["']artist-name["'][^>]*>\s*([^<]+)/i);
  const comboM = html.match(/class=["']maxcombo["'][\s\S]*?class=["']value["'][^>]*>\s*(\d+)/i);
  const lastM = html.match(/LAST PLAY\s*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}\s+[0-9:]+)/i);
  const playM = html.match(/class=["']header["']>\s*PLAY\s*<\/div>\s*<div[^>]*>\s*(\d+)/i);
  const clearM = html.match(/class=["']header["']>\s*CLEAR\s*<\/div>\s*<div[^>]*>\s*(\d+)/i);

  const spIdx = html.search(/class=["'][^"']*style-panel/i);
  const panelHtml = spIdx >= 0 ? html.slice(spIdx) : html;
  const levels = {};
  for (const m of panelHtml.matchAll(
    /<a[^>]*href=["'][^"']*music_detail\.html\?index=[^&"']+&style=(\d+)&difficulty=(\d+)["'][^>]*>(?:(?!<\/a>)[\s\S])*?songdetails_level_(\d+)\.png/gi,
  )) {
    const style = Number(m[1]) === 1 ? "DP" : "SP";
    const diff = DIFF_FROM_NUM[Number(m[2])];
    const lv = Number(m[3]);
    if (diff && Number.isFinite(lv) && lv > 0) {
      levels[`${style}|${diff}`] = lv;
    }
  }

  return {
    artist: artistM ? artistM[1].trim() : null,
    max_combo: comboM ? Number(comboM[1]) : null,
    last_played_at: lastM ? lastM[1].trim() : null,
    play_count: playM ? Number(playM[1]) : null,
    clear_count: clearM ? Number(clearM[1]) : null,
    levels,
  };
}

function loadMeta(metaPath) {
  if (!fs.existsSync(metaPath)) return { schema_version: 1, updated_at: null, songs: {} };
  const doc = readJson(metaPath);
  return { schema_version: 1, updated_at: doc.updated_at || null, songs: doc.songs || {} };
}

function saveMeta(metaPath, meta) {
  meta.schema_version = 1;
  meta.updated_at = nowJst();
  writeJsonAtomic(metaPath, meta);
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
  const gameCfg = sites.games.ddr;
  const started_at = nowJst();
  const snap = snapshotName(started_at);
  const snapDir = path.join(outRoot, GAME, "snapshots", snap);
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);

  const warnings = [];
  let pages_fetched = 0;
  const hub = hubUrl(sites, gameCfg);
  const indexUrl = absUrl(sites, gameCfg, gameCfg.paths.index);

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
    const danUrl = absUrl(sites, gameCfg, gameCfg.paths?.dan_rank || "../eventdata/dan_rank_data.html");
    const danRes = await fetchPage(danUrl, indexUrl);
    const danCheck = classifyKonamiResponse(danRes, {
      requestedUrl: danUrl,
      basicCourseDeny: sites.basic_course_deny,
      requireBasicCourse: false,
      requirePlaydata: false,
    });
    if (!danCheck.ok) {
      if (danCheck.abortRun) {
        return {
          status: danCheck.status,
          abortRun: true,
          exitCode: danCheck.exitCode,
          error: `dan_rank: ${danCheck.reason}`,
          hint: danCheck.hint,
          snapDir,
          started_at,
          pages_fetched,
          warnings,
        };
      }
      warnings.push(`dan_rank: ${danCheck.reason}`);
    } else {
      fs.writeFileSync(path.join(rawDir, "dan-rank.html"), danRes.html);
      pages_fetched++;
    }

    const styles = (gameCfg.fetch?.styles || ["single", "double"]).map((key) => ({
      key,
      rel: key === "single" ? gameCfg.paths.music_single : gameCfg.paths.music_double,
      flareRel:
        key === "single"
          ? gameCfg.paths.flare_single || "flare_data_single.html"
          : gameCfg.paths.flare_double || "flare_data_double.html",
    }));

    for (const { key, flareRel } of styles) {
      await sleep(randDelay());
      const flareUrl = absUrl(sites, gameCfg, flareRel);
      const fRes = await fetchPage(flareUrl, indexUrl);
      const fCheck = classifyKonamiResponse(fRes, {
        requestedUrl: flareUrl,
        basicCourseDeny: sites.basic_course_deny,
        requirePlaydata: false,
      });
      if (!fCheck.ok) {
        if (fCheck.abortRun) {
          return {
            status: fCheck.status,
            abortRun: true,
            exitCode: fCheck.exitCode,
            error: `flare ${key}: ${fCheck.reason}`,
            hint: fCheck.hint,
            snapDir,
            started_at,
            pages_fetched,
            warnings,
          };
        }
        warnings.push(`flare ${key}: ${fCheck.reason}`);
        continue;
      }
      fs.writeFileSync(path.join(rawDir, `flare-${key}.html`), fRes.html);
      pages_fetched++;
    }

    for (const { key, rel } of styles) {
      const baseListUrl = absUrl(sites, gameCfg, rel);
      const buildOffsetUrl = (offset) =>
        `${baseListUrl}?offset=${offset}&filter=0&filtertype=0&display=score`;

      let maxOffset = 0;
      for (let offset = 0; offset <= maxOffset; offset++) {
        if (maxPages != null && offset >= maxPages) break;
        await sleep(randDelay());
        const pageUrl = buildOffsetUrl(offset);
        const res = await fetchPage(pageUrl, offset === 0 ? indexUrl : baseListUrl);
        const check = classifyKonamiResponse(res, {
          requestedUrl: pageUrl,
          basicCourseDeny: sites.basic_course_deny,
        });
        if (!check.ok) {
          return {
            status: check.status,
            abortRun: check.abortRun,
            exitCode: check.exitCode,
            error: `${key} offset=${offset}: ${check.reason}`,
            hint: check.hint,
            snapDir,
            started_at,
            pages_fetched,
            warnings,
          };
        }
        fs.writeFileSync(
          path.join(rawDir, `music-${key}-${String(offset).padStart(3, "0")}.html`),
          res.html,
        );
        pages_fetched++;
        const discovered = discoverMaxOffset(res.html);
        if (discovered > maxOffset) maxOffset = discovered;
      }
    }

    let metaSummary = { fetched: 0, skipped_cached: 0, failed: 0 };
    if (!skipMeta) {
      const dataRoot = resolveDataRoot(root, outRoot);
      const metaPath = path.join(dataRoot, "ddr", "chart-meta.json");
      const meta = loadMeta(metaPath);

      const rawFiles = fs.readdirSync(rawDir).sort();
      const playedCharts = new Map();
      for (const f of rawFiles) {
        let style = null;
        if (/^music-single(?:-\d+)?\.html$/.test(f)) style = "SP";
        else if (/^music-double(?:-\d+)?\.html$/.test(f)) style = "DP";
        else continue;
        for (const c of parseMusicList(fs.readFileSync(path.join(rawDir, f), "utf8"), style)) {
          if (c.score == null) continue;
          const k = `${c.music_index}|${c.style}|${c.difficulty}`;
          const prev = playedCharts.get(k);
          if (!prev || c.score > prev.score) playedCharts.set(k, c);
        }
      }

      const todoAll = [];
      for (const c of playedCharts.values()) {
        const cached = meta.songs[c.music_index]?.charts?.[`${c.style}|${c.difficulty}`];
        if (forceMeta || !cached || cached.last_score !== c.score) {
          todoAll.push(c);
        }
      }
      metaSummary.skipped_cached = playedCharts.size - todoAll.length;
      const todo = maxPages != null ? todoAll.slice(0, maxPages) : todoAll;
      log(
        JSON.stringify({
          game: GAME,
          step: "meta",
          played_charts: playedCharts.size,
          already_cached: metaSummary.skipped_cached,
          to_fetch: todo.length,
        }),
      );

      const detailTpl =
        gameCfg.paths?.music_detail || "music_detail.html?index={index}&style={style}&difficulty={difficulty}";
      for (let i = 0; i < todo.length; i++) {
        const c = todo[i];
        const styleNum = c.style === "DP" ? 1 : 0;
        const diffNum = NUM_FROM_DIFF[c.difficulty];
        if (diffNum == null) continue;
        await sleep(randDelay());
        const detailUrl = absUrl(sites, gameCfg, detailTpl, {
          index: c.music_index,
          style: styleNum,
          difficulty: diffNum,
        });
        const dRes = await fetchPage(detailUrl, indexUrl);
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
              error: `detail ${c.music_index}: ${dCheck.reason}`,
              hint: dCheck.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          metaSummary.failed++;
          warnings.push(`detail fail ${c.music_index}: ${dCheck.reason}`);
          continue;
        }
        pages_fetched++;
        const det = parseMusicDetail(dRes.html);
        const prevSong = meta.songs[c.music_index] || {
          title: c.title,
          artist: null,
          levels: {},
          charts: {},
        };
        meta.songs[c.music_index] = {
          title: c.title || prevSong.title,
          artist: det.artist ?? prevSong.artist ?? null,
          levels: { ...(prevSong.levels || {}), ...(det.levels || {}) },
          charts: {
            ...(prevSong.charts || {}),
            [`${c.style}|${c.difficulty}`]: {
              last_score: c.score,
              max_combo: det.max_combo,
              play_count: det.play_count,
              clear_count: det.clear_count,
              last_played_at: det.last_played_at,
              fetched_at: nowJst(),
            },
          },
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
    metaPath || (dataRoot ? path.join(dataRoot, "ddr", "chart-meta.json") : null);
  const meta =
    resolvedMetaPath && fs.existsSync(resolvedMetaPath)
      ? readJson(resolvedMetaPath)
      : { songs: {} };

  const indexPath = path.join(rawDir, "index.html");
  const danPath = path.join(rawDir, "dan-rank.html");
  const baseProfile = fs.existsSync(indexPath)
    ? parseIndex(fs.readFileSync(indexPath, "utf8"))
    : {};
  const danProfile = fs.existsSync(danPath)
    ? parseDanRank(fs.readFileSync(danPath, "utf8"))
    : { dan_rank: null, dan_rank_dp: null, danRank: null };
  const profile = { ...baseProfile, ...danProfile };

  const files = fs.readdirSync(rawDir).sort();
  const singleFiles = files.filter((f) => /^music-single(?:-\d+)?\.html$/.test(f));
  const doubleFiles = files.filter((f) => /^music-double(?:-\d+)?\.html$/.test(f));

  const charts = [];
  for (const f of singleFiles) {
    charts.push(...parseMusicList(fs.readFileSync(path.join(rawDir, f), "utf8"), "SP", warnings));
  }
  for (const f of doubleFiles) {
    charts.push(...parseMusicList(fs.readFileSync(path.join(rawDir, f), "utf8"), "DP", warnings));
  }

  const map = new Map();
  for (const c of charts) {
    const k = `${c.style}|${c.music_index}|${c.difficulty}`;
    const prev = map.get(k);
    if (!prev || (c.score ?? -1) > (prev.score ?? -1)) map.set(k, c);
  }
  const deduped = [...map.values()];

  const flareSinglePath = path.join(rawDir, "flare-single.html");
  const flareDoublePath = path.join(rawDir, "flare-double.html");
  const flare_targets = {
    sp: fs.existsSync(flareSinglePath)
      ? parseFlareData(fs.readFileSync(flareSinglePath, "utf8"), "SP")
      : null,
    dp: fs.existsSync(flareDoublePath)
      ? parseFlareData(fs.readFileSync(flareDoublePath, "utf8"), "DP")
      : null,
  };
  const levelByKey = new Map();
  for (const group of [flare_targets.sp, flare_targets.dp]) {
    if (!group) continue;
    for (const rows of Object.values(group)) {
      for (const r of rows) {
        if (r.level != null) {
          levelByKey.set(`${r.style}|${r.music_index}|${r.difficulty}`, r.level);
        }
      }
    }
  }
  const enriched = deduped.map((c) => {
    const k = `${c.style}|${c.music_index}|${c.difficulty}`;
    const metaSong = meta.songs?.[c.music_index];
    const metaChart = metaSong?.charts?.[`${c.style}|${c.difficulty}`];
    const lv = levelByKey.get(k) ?? metaSong?.levels?.[`${c.style}|${c.difficulty}`] ?? c.level;
    return {
      ...c,
      level: lv,
      artist: metaSong?.artist ?? null,
      max_combo: metaChart?.max_combo ?? null,
      play_count: metaChart?.play_count ?? null,
      clear_count: metaChart?.clear_count ?? null,
      last_played_at: metaChart?.last_played_at ?? null,
    };
  });

  const charts_parsed = enriched.length;
  const charts_with_score = enriched.filter((c) => c.score && c.score > 0).length;
  const captured_at = nowJst();

  return {
    status: "ok",
    started_at,
    finished_at: captured_at,
    pages_fetched:
      fetchResult?.pages_fetched ??
      (fs.existsSync(indexPath) ? 1 : 0) +
        (fs.existsSync(danPath) ? 1 : 0) +
        singleFiles.length +
        doubleFiles.length +
        (fs.existsSync(flareSinglePath) ? 1 : 0) +
        (fs.existsSync(flareDoublePath) ? 1 : 0),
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
      flare_targets,
      charts: enriched,
    },
  };
}
