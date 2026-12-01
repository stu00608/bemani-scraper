import fs from "node:fs";
import path from "node:path";
import { classifyKonamiResponse, isPremiumDenied } from "../core/classify.mjs";
import { extractTextareaCsv, parseCsvRows } from "../core/csv.mjs";
import {
  decodeHtml,
  ensureDir,
  nowJst,
  randDelay,
  readJson,
  sleep,
  snapshotName,
  writeJsonAtomic,
} from "../core/html.mjs";
import { absUrl, hubUrl } from "../core/sites.mjs";

export const GAME = "iidx";
export const PARSER_VERSION = "2.2.0";

const CSV_DIFFS = ["BEGINNER", "NORMAL", "HYPER", "ANOTHER", "LEGGENDARIA"];
const CSV_LAMP_MAP = {
  "FULLCOMBO CLEAR": "FULL COMBO",
};

export const LAMP_FROM_CLFLG = {
  0: "NO PLAY",
  1: "FAILED",
  2: "ASSIST CLEAR",
  3: "EASY CLEAR",
  4: "CLEAR",
  5: "HARD CLEAR",
  6: "EX HARD CLEAR",
  7: "FULL COMBO",
};

function normalizeDanRank(match) {
  const val = match ? match[1].trim() : "";
  return !val || /^[-―ー]+$/.test(val) ? null : val;
}

export function parseStatus(rawHtml) {
  const html = decodeHtml(rawHtml);
  const dj = html.match(/<td>\s*DJ NAME\s*<\/td>\s*<td>([^<]*)<\/td>/i);
  const id = html.match(/<td>\s*IIDX ID\s*<\/td>\s*<td>(\d{4}-\d{4})<\/td>/i);
  const play = html.match(/<td>\s*プレー回数\s*<\/td>\s*<td>(\d+)\s*回?<\/td>/i);
  const area = html.match(/<td>\s*所属エリア\s*<\/td>\s*<td>([^<]*)<\/td>/i);
  const danSec = html.match(
    /<div class=["']cat-name["']>\s*段位認定\s*<\/div>([\s\S]*?)(?=<div class=["']dj-rank["']|<div id=["']page-top["']|$)/i,
  );
  const dan_rank = danSec
    ? normalizeDanRank(danSec[1].match(/<span>\s*SP\s*<\/span>\s*<\/div>\s*<div>([^<]*)<\/div>/i))
    : null;
  const dan_rank_dp = danSec
    ? normalizeDanRank(danSec[1].match(/<span>\s*DP\s*<\/span>\s*<\/div>\s*<div>([^<]*)<\/div>/i))
    : null;
  return {
    dj_name: dj ? dj[1].trim() : null,
    iidx_id: id ? id[1].trim() : null,
    play_count: play ? Number(play[1]) : null,
    area: area ? area[1].trim() : null,
    dan_rank,
    dan_rank_dp,
    danRank: dan_rank,
  };
}

export function parseSeriesPage(rawHtml, style, warnings = []) {
  const html = decodeHtml(rawHtml);
  const charts = [];
  for (const row of html.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
    const block = row[1];
    if (!/music_info/.test(block)) continue;
    const titleM = block.match(/class=["']music_info["'][^>]*>([^<]+)</i);
    if (!titleM) continue;
    const title = titleM[1].trim();
    if (/^\d+-\d+$/.test(title)) continue;

    const diffM =
      block.match(/<\/a><\/td>\s*<td>(BEGINNER|NORMAL|HYPER|ANOTHER|LEGGENDARIA)<\/td>/i) ||
      block.match(/<td>(BEGINNER|NORMAL|HYPER|ANOTHER|LEGGENDARIA)<\/td>/i);
    if (!diffM) continue;
    const difficulty = diffM[1].toUpperCase();

    const scoreM = block.match(/<td>(\d+)\s*<br\s*\/?>\s*\((\d+)\/(\d+)\)<\/td>/i);
    const score = scoreM ? Number(scoreM[1]) : null;
    const pgreat = scoreM ? Number(scoreM[2]) : null;
    const great = scoreM ? Number(scoreM[3]) : null;

    const clflgM = block.match(/clflg(\d+)\.gif/i);
    const lamp = clflgM
      ? LAMP_FROM_CLFLG[Number(clflgM[1])] || `clflg:${clflgM[1]}`
      : "UNKNOWN";
    if (lamp.startsWith("clflg:")) warnings.push(`unmapped clflg for ${title}`);

    const gradeM = block.match(/score_icon\/([^/"']+)\.(?:gif|png)/i);
    const grade = gradeM && gradeM[1] !== "---" ? gradeM[1].toUpperCase() : null;

    charts.push({
      title,
      style: style.toUpperCase(),
      difficulty,
      level: null,
      score,
      lamp,
      grade,
      pgreat,
      great,
      ex_score: score,
    });
  }
  return charts;
}

function stripTags(s) {
  return decodeHtml(String(s || "").replace(/<[^>]*>/g, "")).trim();
}

export function countBingoLines(gridCleared, size) {
  if (!size || gridCleared.length < size * size) return 0;
  let lines = 0;
  for (let r = 0; r < size; r++) {
    let rowOk = true;
    let colOk = true;
    for (let c = 0; c < size; c++) {
      if (!gridCleared[r * size + c]) rowOk = false;
      if (!gridCleared[c * size + r]) colOk = false;
    }
    if (rowOk) lines++;
    if (colOk) lines++;
  }
  let diag1 = true;
  let diag2 = true;
  for (let i = 0; i < size; i++) {
    if (!gridCleared[i * size + i]) diag1 = false;
    if (!gridCleared[i * size + (size - 1 - i)]) diag2 = false;
  }
  if (diag1) lines++;
  if (diag2) lines++;
  return lines;
}

export function parseBingoIndex(rawHtml) {
  const html = decodeHtml(rawHtml);
  const masterBlock = html.match(/<div class=["']master-list["']>([\s\S]*?)<\/div>/i);
  const masterLink = masterBlock?.[1]?.match(/rival_status\.html\?rival=[^"']+["'][^>]*>([^<]+)<\/a>/i);
  const master_name = masterLink ? masterLink[1].trim() : null;

  const seenTypes = new Set();
  const active_cards = [];
  for (const m of html.matchAll(/href=["']([^"']*\/rival\/bingo\/card\.html\?type=(\d+))["']/gi)) {
    const type = Number(m[2]);
    if (seenTypes.has(type)) continue;
    seenTypes.add(type);
    active_cards.push({ type, href: m[1] });
  }
  return { master_name, active_cards };
}

export function parseBingoCard(rawHtml, { type = null } = {}) {
  const html = decodeHtml(rawHtml);
  if (/class=["']frame error["'][^>]*>[^<]*データがみつかりません/i.test(html)) {
    return null;
  }
  const frameM = html.match(/<div id=["']bingo-edit["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/i) || [
    null,
    html,
  ];
  const body = frameM[1];
  const titleM = body.match(/<span>([^<]+)<\/span>/i);
  const title = titleM ? titleM[1].trim() : null;

  const tableM = body.match(/<div class=["']bingo-table["']>\s*<table[^>]*class=["'][^"']*cell-(\d+)[^"']*["'][^>]*>([\s\S]*?)<\/table>/i);
  const gridCleared = [];
  if (tableM) {
    for (const td of tableM[2].matchAll(/<td([^>]*)>/gi)) {
      gridCleared.push(/\bbingo\b/i.test(td[1]));
    }
  }
  const size = tableM ? Number(tableM[1]) : Math.round(Math.sqrt(gridCleared.length)) || 0;

  const tasks = [];
  const musicM = body.match(/<div class=["']bingo-music["']>\s*<table>([\s\S]*?)<\/table>/i);
  if (musicM) {
    for (const row of musicM[1].matchAll(/<tr>([\s\S]*?)<\/tr>/gi)) {
      const tds = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
      if (tds.length < 5) continue;
      const number = Number(stripTags(tds[0]));
      if (!Number.isFinite(number) || number <= 0) continue;
      const songTitle = stripTags(tds[1]);
      const chartText = stripTags(tds[2]);
      const chartParts = chartText.split(/\s+/);
      const style = chartParts[0] ? chartParts[0].toUpperCase() : null;
      const difficulty = chartParts[1] ? chartParts[1].toUpperCase() : null;
      const level = Number(stripTags(tds[3])) || null;
      const clflgM = tds[4].match(/clflg(\d+)\.gif/i);
      const target_lamp = clflgM
        ? LAMP_FROM_CLFLG[Number(clflgM[1])] || `clflg:${clflgM[1]}`
        : null;
      const statusText = tds[5] ? stripTags(tds[5]) : "";
      const cleared = statusText
        ? statusText === "達成"
        : Boolean(gridCleared[number - 1]);
      tasks.push({
        number,
        title: songTitle,
        style,
        difficulty,
        level,
        target_lamp,
        status: statusText || (cleared ? "達成" : "未達成"),
        cleared,
      });
    }
  }

  const effectiveGrid =
    gridCleared.length === tasks.length && gridCleared.length > 0
      ? gridCleared
      : tasks.map((t) => t.cleared);

  return {
    type,
    title,
    size,
    cleared_count: tasks.filter((t) => t.cleared).length,
    total_count: tasks.length,
    bingo_lines: countBingoLines(effectiveGrid, size),
    tasks,
  };
}

export function parseScoreCsv(csvText, style = "SP") {
  const { headers, rows } = parseCsvRows(csvText);
  if (!headers.length || !String(headers[0]).includes("バージョン")) return [];
  const charts = [];
  const normStyle = String(style).toUpperCase();
  for (const cells of rows) {
    if (cells.length < 41) continue;
    const tail = cells.slice(cells.length - 37);
    const version = cells[0].trim();
    const title = cells.slice(1, cells.length - 39).join(",").trim();
    const genre = cells[cells.length - 39].trim() || null;
    const artist = cells[cells.length - 38].trim() || null;
    const play_count = Number(tail[0]) || 0;
    const last_played_at = tail[36]?.trim() || null;

    for (let d = 0; d < CSV_DIFFS.length; d++) {
      const off = 1 + d * 7;
      const lv = Number(tail[off]) || 0;
      const score = Number(tail[off + 1]) || 0;
      const pgreat = Number(tail[off + 2]) || 0;
      const great = Number(tail[off + 3]) || 0;
      const missRaw = tail[off + 4]?.trim() || "";
      const miss_count = /^\d+$/.test(missRaw) ? Number(missRaw) : null;
      const rawLamp = tail[off + 5]?.trim() || "";
      const lamp = CSV_LAMP_MAP[rawLamp] || rawLamp || "UNKNOWN";
      const rawGrade = tail[off + 6]?.trim() || "";
      const grade = rawGrade && rawGrade !== "---" ? rawGrade.toUpperCase() : null;

      if (lv === 0 && score === 0 && lamp === "NO PLAY") continue;
      charts.push({
        title,
        version,
        genre,
        artist,
        style: normStyle,
        difficulty: CSV_DIFFS[d],
        level: lv > 0 ? lv : null,
        score,
        lamp,
        grade,
        pgreat,
        great,
        miss_count,
        play_count,
        last_played_at,
        ex_score: score,
      });
    }
  }
  return charts;
}

export async function fetchGame(ctx) {
  const {
    sites,
    outRoot,
    fetchPage,
    hasPremium = false,
    currentOnly = false,
    maxPages = null,
    log = console.error,
  } = ctx;
  const gameCfg = sites.games.iidx;
  const started_at = nowJst();
  const snap = snapshotName(started_at);
  const snapDir = path.join(outRoot, GAME, "snapshots", snap);
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);

  const warnings = [];
  let pages_fetched = 0;
  const sp = gameCfg.series_post;
  const statusUrl = absUrl(sites, gameCfg, gameCfg.paths.status);
  const seriesUrl = absUrl(sites, gameCfg, gameCfg.paths.series);
  const hub = hubUrl(sites, gameCfg);

  const postSeries = (list, playStyle, page) => {
    const body = new URLSearchParams({
      list: String(list),
      play_style: String(playStyle),
      rival: "",
      s: String(sp.s),
      page: String(page),
    }).toString();
    return fetchPage(seriesUrl, statusUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
  };

  async function fetchBingoPages() {
    const bingoRel = gameCfg.paths?.bingo || "../rival/bingo/index.html";
    const bingoUrl = absUrl(sites, gameCfg, bingoRel);
    await sleep(randDelay());
    const idxRes = await fetchPage(bingoUrl, statusUrl);
    const idxCheck = classifyKonamiResponse(idxRes, {
      requestedUrl: bingoUrl,
      basicCourseDeny: sites.basic_course_deny,
      requirePlaydata: false,
    });
    if (!idxCheck.ok) {
      if (idxCheck.abortRun) return idxCheck;
      warnings.push(`bingo index skipped: ${idxCheck.reason}`);
      return null;
    }
    fs.writeFileSync(path.join(rawDir, "bingo-index.html"), idxRes.html);
    pages_fetched++;

    const { active_cards } = parseBingoIndex(idxRes.html);
    for (const card of active_cards) {
      const cardUrl = new URL(card.href, sites.host).href;
      await sleep(randDelay());
      const cardRes = await fetchPage(cardUrl, bingoUrl);
      const cardCheck = classifyKonamiResponse(cardRes, {
        requestedUrl: cardUrl,
        basicCourseDeny: sites.basic_course_deny,
        requirePlaydata: false,
      });
      if (!cardCheck.ok) {
        if (cardCheck.abortRun) return cardCheck;
        warnings.push(`bingo card type=${card.type} skipped: ${cardCheck.reason}`);
        continue;
      }
      fs.writeFileSync(path.join(rawDir, `bingo-card-type${card.type}.html`), cardRes.html);
      pages_fetched++;
    }
    return null;
  }

  try {
    const stRes = await fetchPage(statusUrl, hub);
    const stCheck = classifyKonamiResponse(stRes, {
      requestedUrl: statusUrl,
      basicCourseDeny: sites.basic_course_deny,
      requireBasicCourse: false,
    });
    if (!stCheck.ok) {
      return {
        status: stCheck.status,
        abortRun: stCheck.abortRun,
        exitCode: stCheck.exitCode,
        error: stCheck.reason,
        hint: stCheck.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "status.html"), stRes.html);
    pages_fetched++;

    const styles = [
      { key: "sp", play_style: sp.play_style_sp },
      { key: "dp", play_style: sp.play_style_dp },
    ].filter((s) => (gameCfg.fetch?.styles || ["sp", "dp"]).includes(s.key));

    if (hasPremium && !currentOnly && maxPages == null) {
      const dlUrl = absUrl(sites, gameCfg, gameCfg.paths?.score_download || "score_download.html");
      const profile = parseStatus(stRes.html);
      let csvCount = 0;
      let allOk = true;
      for (const style of styles) {
        await sleep(randDelay());
        const dlRes = await fetchPage(dlUrl, dlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `style=${style.key.toUpperCase()}`,
        });
        const dlCheck = classifyKonamiResponse(dlRes, {
          requestedUrl: dlUrl,
          basicCourseDeny: sites.basic_course_deny,
          requirePlaydata: false,
        });
        if (!dlCheck.ok) {
          if (dlCheck.abortRun) {
            return {
              status: dlCheck.status,
              abortRun: true,
              exitCode: dlCheck.exitCode,
              error: `score_download ${style.key}: ${dlCheck.reason}`,
              hint: dlCheck.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          allOk = false;
          break;
        }
        pages_fetched++;
        if (isPremiumDenied(dlRes, dlCheck)) {
          allOk = false;
          break;
        }
        const csv = extractTextareaCsv(dlRes.html);
        if (csv && /^バージョン,/.test(csv)) {
          fs.writeFileSync(path.join(rawDir, `score-${style.key}.csv`), csv + "\n");
          csvCount++;
        }
      }
      if (allOk && (csvCount > 0 || profile.play_count === 0)) {
        const bingoAbort = await fetchBingoPages();
        if (bingoAbort) {
          return {
            status: bingoAbort.status,
            abortRun: true,
            exitCode: bingoAbort.exitCode,
            error: `bingo: ${bingoAbort.reason}`,
            hint: bingoAbort.hint,
            snapDir,
            started_at,
            pages_fetched,
            warnings,
          };
        }
        log(JSON.stringify({ game: GAME, step: "premium_csv", csv_styles: csvCount }));
        writeJsonAtomic(path.join(snapDir, "fetch-meta.json"), {
          started_at,
          finished_at: nowJst(),
          pages_fetched,
          source_mode: "premium_csv",
          styles: styles.map((s) => s.key),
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
        };
      }
      warnings.push("iidx: premium CSV unavailable, falling back to series.html");
    }

    await sleep(randDelay());
    const probeRes = await postSeries(sp.list_for_current_version, sp.play_style_sp, sp.page_start);
    const probeCheck = classifyKonamiResponse(probeRes, {
      requestedUrl: seriesUrl,
      basicCourseDeny: sites.basic_course_deny,
    });
    if (!probeCheck.ok) {
      return {
        status: probeCheck.status,
        abortRun: probeCheck.abortRun,
        exitCode: probeCheck.exitCode,
        error: probeCheck.reason,
        hint: probeCheck.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(
      path.join(rawDir, `series-sp-list${sp.list_for_current_version}-p001.html`),
      probeRes.html,
    );
    pages_fetched++;

    const listSel = (probeRes.html.match(/name=["']list["'][\s\S]*?<\/select>/i) || [""])[0];
    let listVals = [...listSel.matchAll(/value=["'](\d+)["']/g)].map((m) => Number(m[1]));
    if (listVals.length === 0) {
      listVals = [sp.list_for_current_version];
      warnings.push("no list select; current version only");
    }
    if (currentOnly || gameCfg.fetch?.all_versions === false) {
      listVals = [sp.list_for_current_version];
    }
    listVals = [...new Set(listVals)].sort((a, b) => b - a);

    for (const style of styles) {
      for (const list of listVals) {
        if (style.key === "sp" && list === sp.list_for_current_version) continue;
        await sleep(randDelay());
        const res = await postSeries(list, style.play_style, sp.page_start);
        const check = classifyKonamiResponse(res, {
          requestedUrl: seriesUrl,
          basicCourseDeny: sites.basic_course_deny,
        });
        if (!check.ok) {
          return {
            status: check.status,
            abortRun: check.abortRun,
            exitCode: check.exitCode,
            error: `series ${style.key} list=${list}: ${check.reason}`,
            hint: check.hint,
            snapDir,
            started_at,
            pages_fetched,
            warnings,
          };
        }
        fs.writeFileSync(
          path.join(rawDir, `series-${style.key}-list${list}-p001.html`),
          res.html,
        );
        pages_fetched++;
      }
    }

    if (maxPages == null) {
      const bingoAbort = await fetchBingoPages();
      if (bingoAbort) {
        return {
          status: bingoAbort.status,
          abortRun: true,
          exitCode: bingoAbort.exitCode,
          error: `bingo: ${bingoAbort.reason}`,
          hint: bingoAbort.hint,
          snapDir,
          started_at,
          pages_fetched,
          warnings,
        };
      }
    }

    writeJsonAtomic(path.join(snapDir, "fetch-meta.json"), {
      started_at,
      finished_at: nowJst(),
      pages_fetched,
      source_mode: "basic_html",
      list_vals: listVals,
      styles: styles.map((s) => s.key),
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

export function parseSnapshot(snapDir, { fetchResult = null } = {}) {
  const rawDir = path.join(snapDir, "raw");
  const warnings = [...(fetchResult?.warnings || [])];
  const fetchMetaPath = path.join(snapDir, "fetch-meta.json");
  const fetchMeta = fs.existsSync(fetchMetaPath) ? readJson(fetchMetaPath) : null;
  const started_at = fetchResult?.started_at || fetchMeta?.started_at || nowJst();

  const statusPath = path.join(rawDir, "status.html");
  const profile = fs.existsSync(statusPath)
    ? parseStatus(fs.readFileSync(statusPath, "utf8"))
    : {};

  const csvFiles = fs
    .readdirSync(rawDir)
    .filter((f) => /^score-(sp|dp)\.csv$/.test(f))
    .sort();
  const seriesFiles = fs
    .readdirSync(rawDir)
    .filter((f) => /^series-(sp|dp)-list\d+-p\d+\.html$/.test(f))
    .sort();

  let deduped = [];
  let source_mode = "basic_html";

  if (csvFiles.length > 0 || fetchMeta?.source_mode === "premium_csv") {
    source_mode = "premium_csv";
    const charts = [];
    for (const f of csvFiles) {
      const style = (f.match(/^score-(sp|dp)\.csv$/) || [, "sp"])[1];
      charts.push(...parseScoreCsv(fs.readFileSync(path.join(rawDir, f), "utf8"), style));
    }
    const map = new Map();
    for (const c of charts) {
      const k = `${c.style}|${c.version || ""}|${c.title}|${c.difficulty}`;
      const prev = map.get(k);
      if (!prev || (c.score ?? -1) > (prev.score ?? -1)) map.set(k, c);
    }
    deduped = [...map.values()];
  } else {
    const charts = [];
    for (const f of seriesFiles) {
      const style = (f.match(/^series-(sp|dp)-/) || [, "sp"])[1];
      charts.push(...parseSeriesPage(fs.readFileSync(path.join(rawDir, f), "utf8"), style, warnings));
    }
    const map = new Map();
    for (const c of charts) {
      const k = `${c.style}|${c.title}|${c.difficulty}`;
      const prev = map.get(k);
      if (!prev || (c.score ?? -1) > (prev.score ?? -1)) map.set(k, c);
    }
    deduped = [...map.values()];
  }

  const charts_parsed = deduped.length;
  const charts_with_score = deduped.filter((c) => c.score && c.score > 0).length;
  const captured_at = nowJst();

  const bingoIndexPath = path.join(rawDir, "bingo-index.html");
  let bingo = null;
  if (fs.existsSync(bingoIndexPath)) {
    const idx = parseBingoIndex(fs.readFileSync(bingoIndexPath, "utf8"));
    const cardFiles = fs
      .readdirSync(rawDir)
      .filter((f) => /^bingo-card-type\d+\.html$/.test(f))
      .sort();
    const cards = [];
    for (const f of cardFiles) {
      const typeM = f.match(/^bingo-card-type(\d+)\.html$/);
      const type = typeM ? Number(typeM[1]) : null;
      const parsedCard = parseBingoCard(fs.readFileSync(path.join(rawDir, f), "utf8"), { type });
      if (parsedCard) cards.push(parsedCard);
    }
    bingo = {
      master_name: idx.master_name,
      cards,
    };
  }

  return {
    status: "ok",
    started_at,
    finished_at: captured_at,
    pages_fetched:
      fetchResult?.pages_fetched ??
      (fs.existsSync(statusPath) ? 1 : 0) +
        (source_mode === "premium_csv" ? csvFiles.length : seriesFiles.length),
    charts_parsed,
    charts_with_score,
    parser_version: PARSER_VERSION,
    warnings: [...new Set(warnings)].slice(0, 50),
    scores: {
      game: GAME,
      player_id: profile.iidx_id || null,
      captured_at,
      parser_version: PARSER_VERSION,
      source_mode,
      profile,
      bingo,
      charts: deduped,
    },
  };
}
