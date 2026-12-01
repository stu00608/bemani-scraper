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
  resolveDataRoot,
  sleep,
  snapshotName,
  writeJsonAtomic,
} from "../core/html.mjs";
import { absUrl, hubUrl } from "../core/sites.mjs";

export const GAME = "sdvx";
export const PARSER_VERSION = "2.2.0";

const CSV_DIFF_MAP = {
  NOVICE: "NOV",
  ADVANCED: "ADV",
  EXHAUST: "EXH",
  MAXIMUM: "MXM",
  ULTIMATE: "ULT",
  INFINITE: "INF",
  GRAVITY: "GRV",
  HEAVENLY: "HVN",
  VIVID: "VVD",
  EXCEED: "XCD",
  NABLA: "NBL",
};

const CSV_LAMP_MAP = {
  PERFECT: "PUC",
  "ULTIMATE CHAIN": "UC",
  "MAXXIVE COMPLETE": "MXV COMP",
  "EXCESSIVE COMPLETE": "EX COMP",
  COMPLETE: "COMP",
  PLAYED: "CRASH",
};

export const DIFF_FROM_TD = {
  nov: "NOV",
  adv: "ADV",
  exh: "EXH",
  mxm: "MXM",
  inf: "INF",
  ult: "ULT",
};

export const DIFF_FROM_DETAIL_ID = {
  diff_nov: "NOV",
  diff_adv: "ADV",
  diff_exh: "EXH",
  diff_mxm: "MXM",
  diff_ult: "ULT",
  diff_inf: "INF",
  diff_gra: "GRV",
  diff_hvn: "HVN",
  diff_vvd: "VVD",
  diff_xcd: "XCD",
  diff_nbl: "NBL",
};

export const SPECIAL_DIFFS = new Set(["INF", "GRV", "HVN", "VVD", "XCD", "NBL"]);

export const LAMP_FROM_MARK = {
  per: "PUC",
  uc: "UC",
  comp_max: "MXV COMP",
  comp_ex: "EX COMP",
  comp: "COMP",
  play: "CRASH",
  no: "NO PLAY",
};

export function normScore(n) {
  return n == null ? 0 : n;
}

function parseNullableInt(match) {
  if (!match || match[1] === "--") return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

function maxNullable(a, b) {
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

export function parseProfile(rawHtml) {
  const html = decodeHtml(rawHtml);
  const idMatch = html.match(/id="player_id"[^>]*>([^<]+)</);
  const nameMatch = html.match(
    /id="player_name"[\s\S]*?<p>[^<]*<\/p>\s*<p>([^<]+)<\/p>/,
  );
  const vfMatch = html.match(/id="force_point"[^>]*>([^<]+)</);
  const playMatch = html.match(/プレー回数<\/div>\s*<div class="profile_cnt">(\d+)回/);
  const skillMatch = html.match(/profile_skillname_vl"[^>]*>([^<]+)</);
  return {
    player_id: idMatch ? idMatch[1].trim() : null,
    player_name: nameMatch ? nameMatch[1].trim() : null,
    volforce: vfMatch ? Number(vfMatch[1]) : null,
    play_count: playMatch ? Number(playMatch[1]) : null,
    skill_level: skillMatch ? skillMatch[1].trim() : null,
  };
}

function cleanHtmlText(rawFragment) {
  return decodeHtml(rawFragment).replace(/<[^>]+>/g, "").replace(/\u00a0/g, " ").trim();
}

function normCsvKey(s) {
  return String(s || "")
    .normalize("NFKC")
    .replace(/\u00a0/g, " ")
    .replace(/\s*,\s*/g, ",")
    .replace(/\s+/g, " ")
    .trim();
}

function buildTitleCandidates(title, artist) {
  const raw = String(title || "").trim();
  const noExitTunes = raw.replace(/\s*\(EXIT TUNES\)\s*$/i, "").trim();
  const candidates = [];
  if (artist) {
    candidates.push(normCsvKey(`${raw}(${artist})`));
    if (noExitTunes !== raw) candidates.push(normCsvKey(`${noExitTunes}(${artist})`));
  }
  candidates.push(normCsvKey(raw));
  if (noExitTunes !== raw) candidates.push(normCsvKey(noExitTunes));
  return [...new Set(candidates.filter(Boolean))];
}

function iterMusicListRows(rawHtml) {
  const rows = [];
  for (const row of String(rawHtml || "").matchAll(/<tr class="data_col">([\s\S]*?)<\/tr>/g)) {
    const block = row[1];
    const idM = block.match(/music_id=([^"&]+)/);
    const titleM = block.match(/class="detail_pop[^"]*"[^>]*>([\s\S]*?)<\/a>/i);
    if (!idM || !titleM) continue;
    const artistM = block.match(/<div class="artist">([\s\S]*?)<\/div>/i);
    const music_id = decodeHtml(idM[1]);
    const title = cleanHtmlText(titleM[1]);
    const artist = artistM ? cleanHtmlText(artistM[1]) : null;
    const cells = [];
    for (const td of ["nov", "adv", "exh", "mxm", "inf", "ult"]) {
      const cellM = block.match(new RegExp(`<td class="${td}">([\\s\\S]*?)</td>`));
      if (!cellM || !/<img/i.test(cellM[1])) continue;
      const cellHtml = decodeHtml(cellM[1]);
      const markM = cellHtml.match(/rival_mark_([a-z0-9_]+)\.png/i);
      const markKey = markM ? markM[1] : null;
      const scoreM = cellHtml.match(/<br\s*\/?>\s*([0-9]+)/i);
      cells.push({
        td,
        diffKey: DIFF_FROM_TD[td],
        markKey,
        lamp: (markKey && LAMP_FROM_MARK[markKey]) || null,
        score: scoreM ? Number(scoreM[1]) : null,
      });
    }
    rows.push({ music_id, title, artist, cells });
  }
  return rows;
}

function getSongIndex(meta) {
  if (!meta?.songs) return null;
  if (meta._songIndex) return meta._songIndex;
  const byKey = new Map();
  const byTitle = new Map();
  const titleCounts = new Map();
  for (const [id, s] of Object.entries(meta.songs)) {
    if (!s?.title) continue;
    const t = String(s.title).trim();
    titleCounts.set(t, (titleCounts.get(t) || 0) + 1);
  }
  for (const [id, s] of Object.entries(meta.songs)) {
    if (!s?.title) continue;
    const t = String(s.title).trim();
    const a = s.artist ? String(s.artist).trim() : null;
    if (a) byKey.set(`${t}|${a}`, id);
    if (titleCounts.get(t) === 1) byTitle.set(t, id);
  }
  const idx = { byKey, byTitle };
  Object.defineProperty(meta, "_songIndex", { value: idx, writable: true, enumerable: false });
  return idx;
}

/**
 * Resolve canonical music_id from chart metadata so IDs stay stable across Konami key rotations.
 * Falls back to rawId when meta is empty or song is unindexed.
 */
export function resolveCanonicalId(meta, title, artist, rawId) {
  const idx = getSongIndex(meta);
  if (!idx) return rawId;
  const t = String(title || "").trim();
  const a = artist ? String(artist).trim() : null;
  if (a && idx.byKey.has(`${t}|${a}`)) return idx.byKey.get(`${t}|${a}`);
  if (idx.byTitle.has(t)) return idx.byTitle.get(t);
  return rawId;
}

/** Collect song list rows with list scores and lamps from musicdata HTML files. */
export function extractSongsFromListHtml(rawHtml, meta = null) {
  return iterMusicListRows(rawHtml).map(({ music_id, title, artist, cells }) => {
    const canonical_id = resolveCanonicalId(meta, title, artist, music_id);
    const list_scores = {};
    const list_lamps = {};
    for (const c of cells) {
      list_lamps[c.diffKey] = c.lamp || "UNKNOWN";
      list_scores[c.diffKey] = c.score;
    }
    return {
      music_id: canonical_id,
      raw_music_id: music_id,
      title,
      artist,
      list_scores,
      list_lamps,
    };
  });
}

export function songsFromSnap(snapDir, meta = null) {
  const rawDir = path.join(snapDir, "raw");
  const byId = new Map();
  const files = fs
    .readdirSync(rawDir)
    .filter((x) => /^musicdata-\d+\.html$/.test(x))
    .sort();
  for (const f of files) {
    for (const s of extractSongsFromListHtml(fs.readFileSync(path.join(rawDir, f), "utf8"), meta)) {
      byId.set(s.music_id, s);
    }
  }
  return [...byId.values()];
}

/**
 * Parse SDVX data_detail.html cleanly per difficulty box.
 * Takes max(ハイスコア, 過去ハイスコア) and max(EXスコア, 過去EXスコア) because
 * SDVX VII separates Exceed Gear inherited scores into 過去ハイスコア / 過去EXスコア,
 * whereas musicdata/index.html displays the overall best score across versions.
 */
export function parseDetail(rawHtml) {
  const html = decodeHtml(rawHtml);
  const hits = [];
  for (const [domId, diff] of Object.entries(DIFF_FROM_DETAIL_ID)) {
    const marker = `id="${domId}"`;
    const idx = html.indexOf(marker);
    if (idx >= 0) hits.push({ domId, diff, idx });
  }
  hits.sort((a, b) => a.idx - b.idx);

  const charts = {};
  for (let i = 0; i < hits.length; i++) {
    const { domId, diff, idx } = hits[i];
    const nextDiffIdx = i + 1 < hits.length ? hits[i + 1].idx : html.length;
    const nextBoxIdx = html.indexOf('<div class="music_box', idx + 1);
    const endIdx =
      nextBoxIdx >= 0 ? Math.min(nextDiffIdx, nextBoxIdx) : nextDiffIdx;
    const slice = html.slice(idx, endIdx);

    const levelM = slice.match(
      new RegExp(`id="${domId}"[^>]*>\\s*<div class="level">([^<]*)</div>`),
    );
    if (!levelM) continue;
    const levelRaw = levelM[1].trim();
    const levelVal = levelRaw === "" || levelRaw === "--" ? null : Number(levelRaw);

    const current_high_score = parseNullableInt(
      slice.match(/>\s*ハイスコア<\/div>\s*<div class="cnt">([0-9]+|--)/),
    );
    const past_high_score = parseNullableInt(
      slice.match(/過去ハイスコア<\/div>\s*<div class="cnt">([0-9]+|--)/),
    );
    const current_ex_score = parseNullableInt(
      slice.match(/>\s*EXスコア<\/div>\s*<div class="cnt">([0-9]+|--)/),
    );
    const past_ex_score = parseNullableInt(
      slice.match(/過去EXスコア<\/div>\s*<div class="cnt">([0-9]+|--)/),
    );

    charts[diff] = {
      level: Number.isFinite(levelVal) ? levelVal : null,
      high_score: maxNullable(current_high_score, past_high_score),
      ex_score: maxNullable(current_ex_score, past_ex_score),
      current_high_score,
      past_high_score,
      current_ex_score,
      past_ex_score,
    };
  }
  return charts;
}

/** Determine whether a song needs a detail page fetch. */
export function needsFetch(song, metaSong, forceAll = false) {
  if (forceAll || !metaSong?.charts) return true;
  for (const [diff, score] of Object.entries(song.list_scores)) {
    const listLamp = song.list_lamps?.[diff] ?? null;
    const prevLamp = metaSong.last_list_lamps?.[diff] ?? null;
    if (prevLamp && listLamp && prevLamp !== listLamp) return true;

    if (diff === "INF") {
      const special = Object.entries(metaSong.charts).find(([d]) => SPECIAL_DIFFS.has(d));
      if (!special) {
        if (
          metaSong.special_locked === true &&
          normScore(score) === 0 &&
          (!listLamp || listLamp === "NO PLAY")
        ) {
          continue;
        }
        return true;
      }
      if (normScore(special[1].high_score) !== normScore(score)) return true;
      continue;
    }
    const cached = metaSong.charts[diff];
    if (!cached) return true;
    if (normScore(cached.high_score) !== normScore(score)) return true;
  }
  return false;
}

function loadMeta(metaPath) {
  if (!fs.existsSync(metaPath)) return { schema_version: 2, updated_at: null, songs: {} };
  return readJson(metaPath);
}

function saveMeta(metaPath, meta) {
  meta.schema_version = 2;
  meta.updated_at = nowJst();
  writeJsonAtomic(metaPath, meta);
}

/** Parse SDVX official score CSV exported from playdata/download/index.html. */
export function parseScoreCsv(csvText) {
  const { headers, rows } = parseCsvRows(csvText);
  if (!headers.length || !String(headers[0]).includes("楽曲名")) return [];
  const charts = [];
  for (const cells of rows) {
    if (cells.length < 11) continue;
    const tail = cells.slice(cells.length - 10);
    const title = cells
      .slice(0, cells.length - 10)
      .join(",")
      .replace(/\u00a0/g, " ")
      .trim();
    const diffRaw = tail[0].trim().toUpperCase();
    const difficulty = CSV_DIFF_MAP[diffRaw] || diffRaw;
    const levelNum = Number(tail[1]);
    const level = Number.isFinite(levelNum) && levelNum > 0 ? levelNum : null;
    const lampRaw = tail[2].trim().toUpperCase();
    const lamp = CSV_LAMP_MAP[lampRaw] || tail[2].trim();
    const grade = tail[3]?.trim() || null;
    const score = Number(tail[4]) || 0;
    const ex_score = Number(tail[5]) || 0;
    const play_count = Number(tail[6]) || 0;
    const clear_count = Number(tail[7]) || 0;
    const uc_count = Number(tail[8]) || 0;
    const puc_count = Number(tail[9]) || 0;
    charts.push({
      title,
      difficulty,
      level,
      lamp,
      grade,
      score,
      ex_score,
      play_count,
      clear_count,
      uc_count,
      puc_count,
    });
  }
  return charts;
}

function matchCsvItems(items, csvRows) {
  const indexed = csvRows.map((r, idx) => ({
    ...r,
    idx,
    slot: SPECIAL_DIFFS.has(r.difficulty) ? "INF" : r.difficulty,
    titleKey: normCsvKey(r.title),
  }));
  const claimed = new Set();
  const pushIndex = (map, k, idx) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(idx);
  };
  const byKeySlotScore = new Map();
  const byKeySlot = new Map();
  const bySlotScoreLamp = new Map();
  for (const r of indexed) {
    pushIndex(byKeySlotScore, `${r.titleKey}|${r.slot}|${r.score}`, r.idx);
    pushIndex(byKeySlot, `${r.titleKey}|${r.slot}`, r.idx);
    pushIndex(bySlotScoreLamp, `${r.slot}|${r.score}|${r.lamp}`, r.idx);
  }
  const unclaimed = (arr) => (arr || []).filter((idx) => !claimed.has(idx));
  const matches = new Array(items.length).fill(null);

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.score || it.score <= 0) continue;
    const candidates = buildTitleCandidates(it.title, it.artist);
    let pick = null;
    for (const ck of candidates) {
      const exact = unclaimed(byKeySlotScore.get(`${ck}|${it.slot}|${it.score}`));
      if (exact.length > 0) {
        pick = exact[0];
        break;
      }
    }
    if (pick == null) {
      for (const ck of candidates) {
        const bySlot = unclaimed(byKeySlot.get(`${ck}|${it.slot}`));
        if (bySlot.length === 1) {
          pick = bySlot[0];
          break;
        }
      }
    }
    if (pick != null) {
      claimed.add(pick);
      matches[i] = indexed[pick];
    }
  }

  // Fallback for chart-specific CSV titles (e.g. `Help me, ERINNNNNN!! - SH Style -` -> `Help me， CODYYYYYY!!`)
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (matches[i] || !it.score || it.score <= 0) continue;
    const uniq = unclaimed(bySlotScoreLamp.get(`${it.slot}|${it.score}|${it.lamp}`));
    if (uniq.length === 1) {
      claimed.add(uniq[0]);
      matches[i] = indexed[uniq[0]];
    }
  }

  return matches;
}

function enrichMetaFromCsv(songs, csvRows, meta) {
  const items = [];
  for (const song of songs) {
    for (const [diff, score] of Object.entries(song.list_scores || {})) {
      if (!score || score <= 0) continue;
      items.push({
        song,
        title: song.title,
        artist: song.artist,
        slot: diff,
        score,
        lamp: song.list_lamps?.[diff] || null,
      });
    }
  }
  const matches = matchCsvItems(items, csvRows);
  const bySongId = new Map();
  for (let i = 0; i < items.length; i++) {
    if (!matches[i]) continue;
    const s = items[i].song;
    if (!bySongId.has(s.music_id)) bySongId.set(s.music_id, { song: s, hits: [] });
    bySongId.get(s.music_id).hits.push(matches[i]);
  }
  for (const { song, hits } of bySongId.values()) {
    const prev = meta.songs[song.music_id] || { title: song.title, charts: {} };
    const charts = { ...(prev.charts || {}) };
    for (const r of hits) {
      const ex = charts[r.difficulty] || {};
      charts[r.difficulty] = {
        ...ex,
        level: r.level ?? ex.level ?? null,
        high_score: maxNullable(r.score, ex.high_score ?? null),
        ex_score: maxNullable(r.ex_score, ex.ex_score ?? null),
      };
    }
    const hasInfInList = Boolean(song.list_scores?.INF !== undefined);
    const hasSpecial = Object.keys(charts).some((d) => SPECIAL_DIFFS.has(d));
    meta.songs[song.music_id] = {
      ...prev,
      title: song.title,
      artist: song.artist || prev.artist || null,
      charts,
      special_locked: hasInfInList && !hasSpecial,
      last_list_lamps: song.list_lamps,
      fetched_at: nowJst(),
    };
  }
}

export async function fetchGame(ctx) {
  const {
    root,
    sites,
    outRoot,
    fetchPage,
    hasPremium = false,
    skipMeta = false,
    forceMeta = false,
    log = console.error,
  } = ctx;
  const gameCfg = sites.games.sdvx;
  const started_at = nowJst();
  const snap = snapshotName(started_at);
  const snapDir = path.join(outRoot, GAME, "snapshots", snap);
  const rawDir = path.join(snapDir, "raw");
  ensureDir(rawDir);

  const hub = hubUrl(sites, gameCfg);
  const profileUrl = absUrl(sites, gameCfg, gameCfg.paths.profile);
  const musicUrl = absUrl(sites, gameCfg, gameCfg.paths.musicdata);
  const warnings = [];
  let pages_fetched = 0;

  try {
    const profRes = await fetchPage(profileUrl, hub);
    const profCheck = classifyKonamiResponse(profRes, {
      requestedUrl: profileUrl,
      basicCourseDeny: sites.basic_course_deny,
      requireBasicCourse: false,
    });
    if (!profCheck.ok) {
      return {
        status: profCheck.status,
        abortRun: profCheck.abortRun,
        exitCode: profCheck.exitCode,
        error: profCheck.reason,
        hint: profCheck.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "profile.html"), profRes.html);
    pages_fetched++;

    await sleep(randDelay());
    const md1Res = await fetchPage(musicUrl, profileUrl);
    const md1Check = classifyKonamiResponse(md1Res, {
      requestedUrl: musicUrl,
      basicCourseDeny: sites.basic_course_deny,
    });
    if (!md1Check.ok) {
      return {
        status: md1Check.status,
        abortRun: md1Check.abortRun,
        exitCode: md1Check.exitCode,
        error: md1Check.reason,
        hint: md1Check.hint,
        snapDir,
        started_at,
        pages_fetched,
        warnings,
      };
    }
    fs.writeFileSync(path.join(rawDir, "musicdata-001.html"), md1Res.html);
    pages_fetched++;

    const selectM = md1Res.html.match(/<select[^>]*id="search_page"[^>]*>([\s\S]*?)<\/select>/);
    let lastPage = 1;
    if (!selectM) {
      warnings.push("no #search_page; fetched page 1 only");
    } else {
      const optVals = [...selectM[1].matchAll(/<option[^>]*value="(\d+)"/g)].map((x) =>
        Number(x[1]),
      );
      if (optVals.length > 0) lastPage = optVals[optVals.length - 1];
      else warnings.push("empty #search_page; fetched page 1 only");
    }

    for (let p = 2; p <= lastPage; p++) {
      await sleep(randDelay());
      const pageUrl = `${musicUrl}?&sort=0&page=${p}`;
      const pRes = await fetchPage(pageUrl, musicUrl);
      const pCheck = classifyKonamiResponse(pRes, {
        requestedUrl: pageUrl,
        basicCourseDeny: sites.basic_course_deny,
      });
      if (!pCheck.ok) {
        return {
          status: pCheck.status,
          abortRun: pCheck.abortRun,
          exitCode: pCheck.exitCode,
          error: `musicdata page ${p}: ${pCheck.reason}`,
          hint: pCheck.hint,
          snapDir,
          started_at,
          pages_fetched,
          warnings,
        };
      }
      fs.writeFileSync(path.join(rawDir, `musicdata-${String(p).padStart(3, "0")}.html`), pRes.html);
      pages_fetched++;
    }

    let metaSummary = { mode: "basic_html", fetched: 0, skipped_cached: 0, failed: 0 };
    if (!skipMeta) {
      const dataRoot = resolveDataRoot(root, outRoot);
      const metaPath = path.join(dataRoot, "sdvx", "chart-meta.json");
      const meta = loadMeta(metaPath);
      const songs = songsFromSnap(snapDir, meta);

      let usedPremiumCsv = false;
      if (hasPremium && !forceMeta) {
        await sleep(randDelay());
        const dlUrl = absUrl(sites, gameCfg, gameCfg.paths?.download || "download/index.html");
        const dlRes = await fetchPage(dlUrl, dlUrl, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: "method=display",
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
              error: `download CSV: ${dlCheck.reason}`,
              hint: dlCheck.hint,
              snapDir,
              started_at,
              pages_fetched,
              warnings,
            };
          }
          warnings.push(`sdvx: CSV request failed (${dlCheck.reason}), falling back to data_detail`);
        } else if (isPremiumDenied(dlRes, dlCheck)) {
          warnings.push("sdvx: premium course not active on download page, falling back to data_detail");
        } else {
          const csv = extractTextareaCsv(dlRes.html, "score_data");
          const csvRows = csv ? parseScoreCsv(csv) : [];
          const hasAnyPlayed = songs.some((s) =>
            Object.values(s.list_scores || {}).some((sc) => sc && sc > 0),
          );
          if (csv && /^楽曲名,/.test(csv) && (csvRows.length > 0 || !hasAnyPlayed)) {
            fs.writeFileSync(path.join(rawDir, "scores.csv"), csv + "\n");
            pages_fetched++;
            enrichMetaFromCsv(songs, csvRows, meta);
            saveMeta(metaPath, meta);
            metaSummary = {
              mode: "premium_csv",
              csv_rows: csvRows.length,
              fetched: 0,
              skipped_cached: songs.length,
              failed: 0,
            };
            usedPremiumCsv = true;
            log(JSON.stringify({ game: GAME, step: "premium_csv", rows: csvRows.length }));
          } else {
            warnings.push("sdvx: CSV textarea missing or empty, falling back to data_detail");
          }
        }
      }

      if (!usedPremiumCsv) {
        const todo = songs.filter((s) => needsFetch(s, meta.songs[s.music_id], forceMeta));
        metaSummary.skipped_cached = songs.length - todo.length;
        log(
          JSON.stringify({
            game: GAME,
            step: "meta",
            songs_in_snap: songs.length,
            already_cached: metaSummary.skipped_cached,
            to_fetch: todo.length,
          }),
        );

        for (let i = 0; i < todo.length; i++) {
          const song = todo[i];
          await sleep(randDelay());
          const detailUrl = absUrl(sites, gameCfg, gameCfg.paths.music_detail, {
            id: song.raw_music_id || song.music_id,
          });
          const dRes = await fetchPage(detailUrl, musicUrl);
          const dCheck = classifyKonamiResponse(dRes, {
            requestedUrl: detailUrl,
            basicCourseDeny: sites.basic_course_deny,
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
          const hasInfInList = Boolean(song.list_scores?.INF !== undefined);
          const hasSpecialInDetail = Object.keys(charts).some((d) => SPECIAL_DIFFS.has(d));
          meta.songs[song.music_id] = {
            title: song.title,
            artist: song.artist || null,
            charts,
            special_locked: hasInfInList && !hasSpecialInDetail,
            last_list_lamps: song.list_lamps,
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
        if (todo.length === 0) {
          // Persist lamp cache without network calls if missing on existing entries
          let touched = false;
          for (const s of songs) {
            const entry = meta.songs[s.music_id];
            if (entry && !entry.last_list_lamps) {
              entry.last_list_lamps = s.list_lamps;
              touched = true;
            }
          }
          if (touched) saveMeta(metaPath, meta);
        }
      }
    }

    writeJsonAtomic(path.join(snapDir, "fetch-meta.json"), {
      started_at,
      finished_at: nowJst(),
      pages_fetched,
      last_page: lastPage,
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

function enrichFromMeta(music_id, td, meta, warnings, title) {
  const song = meta.songs?.[music_id];
  if (!song?.charts) {
    return { difficulty: DIFF_FROM_TD[td], level: null, ex_score: null };
  }
  if (td === "inf") {
    const hit = Object.entries(song.charts).find(([d]) => SPECIAL_DIFFS.has(d));
    if (!hit) {
      if (!song.special_locked) {
        warnings.push(`meta missing special diff for "${title}" (${music_id})`);
      }
      return { difficulty: "INF", level: null, ex_score: null };
    }
    const [difficulty, c] = hit;
    return { difficulty, level: c.level ?? null, ex_score: c.ex_score ?? null };
  }
  const difficulty = DIFF_FROM_TD[td];
  const c = song.charts[difficulty];
  return { difficulty, level: c?.level ?? null, ex_score: c?.ex_score ?? null };
}

export function parseMusicPage(rawHtml, meta, warnings = []) {
  const charts = [];
  for (const row of iterMusicListRows(rawHtml)) {
    const music_id = resolveCanonicalId(meta, row.title, row.artist, row.music_id);
    for (const c of row.cells) {
      let lamp = c.lamp;
      if (!lamp) {
        lamp = c.markKey ? `mark:${c.markKey}` : "UNKNOWN";
        warnings.push(`unmapped lamp for "${row.title}" ${c.td}: ${lamp}`);
      }
      const enriched = enrichFromMeta(music_id, c.td, meta, warnings, row.title);
      charts.push({
        title: row.title,
        artist: row.artist,
        music_id,
        difficulty: enriched.difficulty,
        level: enriched.level,
        score: c.score,
        lamp,
        ex_score: enriched.ex_score,
      });
    }
  }
  return charts;
}

export function parseSnapshot(snapDir, { root, outRoot = null, metaPath = null, fetchResult = null } = {}) {
  const rawDir = path.join(snapDir, "raw");
  const warnings = [...(fetchResult?.warnings || [])];
  const fetchMetaPath = path.join(snapDir, "fetch-meta.json");
  const fetchMeta = fs.existsSync(fetchMetaPath) ? readJson(fetchMetaPath) : null;
  const started_at = fetchResult?.started_at || fetchMeta?.started_at || nowJst();

  const dataRoot = resolveDataRoot(root, outRoot);
  const resolvedMetaPath =
    metaPath || (dataRoot ? path.join(dataRoot, "sdvx", "chart-meta.json") : null);
  const meta =
    resolvedMetaPath && fs.existsSync(resolvedMetaPath)
      ? readJson(resolvedMetaPath)
      : { songs: {} };

  const profilePath = path.join(rawDir, "profile.html");
  const profile = fs.existsSync(profilePath)
    ? parseProfile(fs.readFileSync(profilePath, "utf8"))
    : {};

  const musicFiles = fs
    .readdirSync(rawDir)
    .filter((f) => /^musicdata-\d+\.html$/.test(f))
    .sort();
  let charts = [];
  for (const f of musicFiles) {
    charts.push(...parseMusicPage(fs.readFileSync(path.join(rawDir, f), "utf8"), meta, warnings));
  }

  const csvPath = path.join(rawDir, "scores.csv");
  const hasCsv = fs.existsSync(csvPath);
  if (hasCsv) {
    const csvRows = parseScoreCsv(fs.readFileSync(csvPath, "utf8"));
    const items = charts.map((c) => ({
      title: c.title,
      artist: c.artist,
      slot: SPECIAL_DIFFS.has(c.difficulty) ? "INF" : c.difficulty,
      score: normScore(c.score),
      lamp: c.lamp,
    }));
    const matches = matchCsvItems(items, csvRows);
    charts = charts.map((c, idx) => {
      const hit = matches[idx];
      if (!hit) return c;
      return {
        ...c,
        difficulty: hit.difficulty,
        level: hit.level ?? c.level,
        ex_score: maxNullable(hit.ex_score, c.ex_score),
        grade: hit.grade,
        play_count: hit.play_count,
        clear_count: hit.clear_count,
        uc_count: hit.uc_count,
        puc_count: hit.puc_count,
      };
    });
  }

  const source_mode = hasCsv ? "premium_csv" : "basic_html";
  const charts_parsed = charts.length;
  const charts_with_score = charts.filter((c) => c.score && c.score > 0).length;
  const captured_at = nowJst();

  return {
    status: "ok",
    started_at,
    finished_at: captured_at,
    pages_fetched: fetchResult?.pages_fetched ?? 1 + musicFiles.length + (hasCsv ? 1 : 0),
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
      source_mode,
      profile,
      charts,
    },
  };
}
