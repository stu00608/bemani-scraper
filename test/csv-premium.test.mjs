import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { classifyKonamiResponse, isPremiumDenied } from "../src/core/classify.mjs";
import { extractTextareaCsv, parseCsvRows } from "../src/core/csv.mjs";
import { checkDropGuard } from "../src/core/storage.mjs";
import * as ddr from "../src/games/ddr.mjs";
import * as iidx from "../src/games/iidx.mjs";
import * as sdvx from "../src/games/sdvx.mjs";
import { loadSites } from "../src/core/sites.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

test("extractTextareaCsv and parseCsvRows handle &#13; newlines, BOM, NBSP, bare Konami quotes, and quoted: true", () => {
  const html = `
    <textarea id="score_data">\uFEFF楽曲名,難易度,楽曲レベル&#13;Trinity&nbsp;∇urst\u00a0II,EXHAUST,17.5&#13;Zany Arcadia "E",MAXIMUM,19.1&#13;</textarea>
  `;
  const csv = extractTextareaCsv(html, "score_data");
  assert.equal(csv, '楽曲名,難易度,楽曲レベル\nTrinity ∇urst\u00a0II,EXHAUST,17.5\nZany Arcadia "E",MAXIMUM,19.1');
  const parsed = parseCsvRows(csv);
  assert.deepEqual(parsed.headers, ["楽曲名", "難易度", "楽曲レベル"]);
  assert.deepEqual(parsed.rows, [
    ["Trinity ∇urst\u00a0II", "EXHAUST", "17.5"],
    ['Zany Arcadia "E"', "MAXIMUM", "19.1"],
  ]);

  const quotedParsed = parseCsvRows('"a,b",c\n1,2\n', { quoted: true });
  assert.deepEqual(quotedParsed.headers, ["a,b", "c"]);
  assert.deepEqual(quotedParsed.rows, [["1", "2"]]);
});

test("classifyKonamiResponse exposes hasPremium and isPremiumDenied ignores script errormessage", () => {
  const errDict = { 3: { maintxt: "プレミアムコースへの加入が必要です。", path: "/payment/p/select_course.html?course=eaPREMIUM" } };
  const makeHtml = (course, visibleExtra = "") =>
    `<html><body>OK${visibleExtra}<script>ea_common_template.userstatus=${JSON.stringify({ state: { login: true, eapass: true, playdata: true, course }, errormessage: errDict })};</script></body></html>`;
  const basic = classifyKonamiResponse({ status: 200, url: "https://p.eagate.573.jp/game/sdvx/vii/", html: makeHtml({ eaBASIC: true, eaPREMIUM: false }) });
  const premHtml = makeHtml({ eaBASIC: true, eaPREMIUM: true });
  const prem = classifyKonamiResponse({ status: 200, url: "https://p.eagate.573.jp/game/sdvx/vii/", html: premHtml });
  assert.equal(basic.hasPremium, false);
  assert.equal(prem.hasPremium, true);
  assert.equal(isPremiumDenied({ html: premHtml }, prem), false);
  assert.equal(isPremiumDenied({ html: makeHtml({ eaBASIC: true, eaPREMIUM: false }) }, basic), true);
  assert.equal(
    isPremiumDenied({ html: makeHtml({ eaBASIC: true }, '<a href="/payment/p/select_course.html?course=eaPREMIUM">join</a>') }),
    true,
  );
});

test("sdvx.fetchGame uses premium_csv even when userstatus script contains select_course.html?course=eaPREMIUM", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-sdvx-prem-script-"));
  try {
    const sites = loadSites(ROOT);
    const usScript = `<script>ea_common_template.userstatus=${JSON.stringify({
      state: { login: true, eapass: true, playdata: true, course: { eaBASIC: true, eaPREMIUM: true } },
      errormessage: { 3: { path: "/payment/p/select_course.html?course=eaPREMIUM" } },
    })};</script>`;
    const fetchPage = async (url, _ref, opts) => {
      if (url.includes("profile")) {
        return { status: 200, url, html: `<div id="player_id">SV-1</div>${usScript}` };
      }
      if (url.includes("download/index.html") && opts?.method === "POST") {
        return {
          status: 200,
          url,
          html: `<textarea id="score_data">楽曲名,難易度,楽曲レベル,クリアランク,スコアグレード,ハイスコア,EXスコア,プレー回数,クリア回数,ULTIMATE CHAIN,PERFECT&#13;Trinity&nbsp;∇urst,EXHAUST,17.5,PERFECT,S,10000000,5558,3,3,0,1&#13;</textarea>${usScript}`,
        };
      }
      return {
        status: 200,
        url,
        html: `<select id="search_page"><option value="1">1</option></select><table><tr class="data_col"><td><a class="detail_pop" href="data_detail.html?music_id=m123">Trinity&nbsp;∇urst</a></td><td class="nov"><br></td><td class="adv"><br></td><td class="exh"><img src="rival_mark_per.png"><br>10000000</td><td class="mxm"><br></td><td class="inf"><br></td><td class="ult"><br></td></tr></table>${usScript}`,
      };
    };
    const res = await sdvx.fetchGame({ root: tmp, sites, outRoot: path.join(tmp, "out"), fetchPage, hasPremium: true, log: () => {} });
    assert.equal(res.status, "ok");
    assert.equal(res.meta?.mode, "premium_csv");
    assert.equal(res.warnings.length, 0);
    assert.ok(fs.existsSync(path.join(res.snapDir, "raw", "scores.csv")));
    const parsed = sdvx.parseSnapshot(res.snapDir, { root: tmp, outRoot: path.join(tmp, "out"), fetchResult: res });
    assert.equal(parsed.scores.source_mode, "premium_csv");
    assert.equal(parsed.scores.charts[0].ex_score, 5558);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("iidx.fetchGame extracts premium_csv even when userstatus script contains select_course.html?course=eaPREMIUM", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-iidx-prem-script-"));
  try {
    const sites = loadSites(ROOT);
    const usScript = `<script>ea_common_template.userstatus=${JSON.stringify({
      state: { login: true, eapass: true, playdata: true, course: { eaBASIC: true, eaPREMIUM: true } },
      errormessage: { 3: { path: "/payment/p/select_course.html?course=eaPREMIUM" } },
    })};</script>`;
    const csvHeader = "バージョン,タイトル,ジャンル,アーティスト,プレー回数,BEGINNER 難易度,BEGINNER スコア,BEGINNER PGreat,BEGINNER Great,BEGINNER ミスカウント,BEGINNER クリアタイプ,BEGINNER DJ LEVEL,NORMAL 難易度,NORMAL スコア,NORMAL PGreat,NORMAL Great,NORMAL ミスカウント,NORMAL クリアタイプ,NORMAL DJ LEVEL,HYPER 難易度,HYPER スコア,HYPER PGreat,HYPER Great,HYPER ミスカウント,HYPER クリアタイプ,HYPER DJ LEVEL,ANOTHER 難易度,ANOTHER スコア,ANOTHER PGreat,ANOTHER Great,ANOTHER ミスカウント,ANOTHER クリアタイプ,ANOTHER DJ LEVEL,LEGGENDARIA 難易度,LEGGENDARIA スコア,LEGGENDARIA PGreat,LEGGENDARIA Great,LEGGENDARIA ミスカウント,LEGGENDARIA クリアタイプ,LEGGENDARIA DJ LEVEL,最終プレー日時";
    const csvRow = "ZINRAI,月下散刄,ORBITALIC,U1,1,0,0,0,0,---,NO PLAY,---,7,0,0,0,---,NO PLAY,---,10,1615,722,171,3,FULLCOMBO CLEAR,AA,0,0,0,0,---,NO PLAY,---,0,0,0,0,---,NO PLAY,---,2026-09-23 21:55";
    let bingoCalls = 0;
    const fetchPage = async (url, _ref, opts) => {
      if (url.includes("bingo")) bingoCalls++;
      if (url.includes("status.html")) {
        return { status: 200, url, html: `<table><tr><td>DJ NAME</td><td>PLAYER</td></tr><tr><td>IIDX ID</td><td>1234-5678</td></tr><tr><td>プレー回数</td><td>25回</td></tr></table>${usScript}` };
      }
      if (url.includes("score_download.html") && opts?.method === "POST" && opts?.body === "style=SP") {
        return { status: 200, url, html: `<textarea>${csvHeader}&#13;${csvRow}&#13;</textarea>${usScript}` };
      }
      return { status: 200, url, html: `<html><body>no dp</body>${usScript}</html>` };
    };
    const res = await iidx.fetchGame({ root: tmp, sites, outRoot: path.join(tmp, "out"), fetchPage, hasPremium: true, log: () => {} });
    assert.equal(res.status, "ok");
    assert.equal(bingoCalls, 1);
    assert.equal(res.warnings.length, 0);
    assert.ok(fs.existsSync(path.join(res.snapDir, "raw", "score-sp.csv")));
    const parsed = iidx.parseSnapshot(res.snapDir, { fetchResult: res });
    assert.equal(parsed.scores.source_mode, "premium_csv");
    assert.equal(parsed.charts_with_score, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("iidx.parseScoreCsv extracts level, miss_count, inherited score=0 lamps, and falls back when CSV missing", async () => {
  const csv = [
    "バージョン,タイトル,ジャンル,アーティスト,プレー回数,BEGINNER 難易度,BEGINNER スコア,BEGINNER PGreat,BEGINNER Great,BEGINNER ミスカウント,BEGINNER クリアタイプ,BEGINNER DJ LEVEL,NORMAL 難易度,NORMAL スコア,NORMAL PGreat,NORMAL Great,NORMAL ミスカウント,NORMAL クリアタイプ,NORMAL DJ LEVEL,HYPER 難易度,HYPER スコア,HYPER PGreat,HYPER Great,HYPER ミスカウント,HYPER クリアタイプ,HYPER DJ LEVEL,ANOTHER 難易度,ANOTHER スコア,ANOTHER PGreat,ANOTHER Great,ANOTHER ミスカウント,ANOTHER クリアタイプ,ANOTHER DJ LEVEL,LEGGENDARIA 難易度,LEGGENDARIA スコア,LEGGENDARIA PGreat,LEGGENDARIA Great,LEGGENDARIA ミスカウント,LEGGENDARIA クリアタイプ,LEGGENDARIA DJ LEVEL,最終プレー日時",
    "ZINRAI,月下散刄,ORBITALIC,U1,1,0,0,0,0,---,NO PLAY,---,7,0,0,0,---,NO PLAY,---,10,1615,722,171,3,FULLCOMBO CLEAR,AA,12,0,0,0,---,HARD CLEAR,---,0,0,0,0,---,NO PLAY,---,2026-09-23 21:55",
  ].join("\n");

  const charts = iidx.parseScoreCsv(csv, "SP");
  assert.equal(charts.length, 3);
  const hyper = charts.find((c) => c.difficulty === "HYPER");
  assert.deepEqual(hyper, {
    title: "月下散刄",
    version: "ZINRAI",
    genre: "ORBITALIC",
    artist: "U1",
    style: "SP",
    difficulty: "HYPER",
    level: 10,
    score: 1615,
    lamp: "FULL COMBO",
    grade: "AA",
    pgreat: 722,
    great: 171,
    miss_count: 3,
    play_count: 1,
    last_played_at: "2026-09-23 21:55",
    ex_score: 1615,
  });
  const another = charts.find((c) => c.difficulty === "ANOTHER");
  assert.equal(another.score, 0);
  assert.equal(another.lamp, "HARD CLEAR");
  assert.equal(another.level, 12);

  // Fallback test: hasPremium=true, but POST score_download returns empty form without textarea -> falls back to series.html
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-iidx-fallback-"));
  try {
    const sites = loadSites(ROOT);
    const seenUrls = [];
    const us = JSON.stringify({ state: { login: true, eapass: true, playdata: true, course: { eaBASIC: true, eaPREMIUM: true } } });
    const fetchPage = async (url, _ref, opts) => {
      seenUrls.push(`${opts?.method || "GET"} ${url}`);
      if (url.includes("status.html")) {
        return {
          status: 200,
          url,
          html: `<table><tr><td>DJ NAME</td><td>PLAYER</td></tr><tr><td>IIDX ID</td><td>1234-5678</td></tr><tr><td>プレー回数</td><td>25回</td></tr></table><script>ea_common_template.userstatus=${us};</script>`,
        };
      }
      if (url.includes("score_download.html")) {
        return {
          status: 200,
          url,
          html: `<html><body><form>NO TEXTAREA</form><script>ea_common_template.userstatus=${us};</script></body></html>`,
        };
      }
      return {
        status: 200,
        url,
        html: `<select name="list"><option value="33">ZINRAI</option></select><table><tr><td><a href="/music_info.html?index=1" class="music_info">Sample</a></td><td>HYPER</td><td><img src="score_icon/AA.gif"/></td><td>1500<br>(600/300)</td><td><img src="score_icon/clflg5.gif"/></td></tr></table><script>ea_common_template.userstatus=${us};</script>`,
      };
    };
    const res = await iidx.fetchGame({ root: tmp, sites, outRoot: path.join(tmp, "out"), fetchPage, hasPremium: true, log: () => {} });
    assert.equal(res.status, "ok");
    assert.ok(seenUrls.some((u) => u.includes("POST") && u.includes("score_download.html")));
    assert.ok(seenUrls.some((u) => u.includes("POST") && u.includes("series.html")));
    assert.ok(res.warnings.some((w) => w.includes("falling back to series.html")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("sdvx.parseScoreCsv and parseSnapshot handle HTML &lt;, bare quotes, fullwidth comma, EXIT TUNES, duplicate artist titles, and chart renames", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-sdvx-csv-"));
  try {
    const snapDir = path.join(tmp, "out", "sdvx", "snapshots", "2026-11-18T12-00-00+09-00");
    fs.mkdirSync(path.join(snapDir, "raw"), { recursive: true });
    fs.writeFileSync(
      path.join(snapDir, "raw", "profile.html"),
      `<div id="player_id">SV-0000-0001</div><div id="player_name"><p>T</p><p>TESTUSER</p></div><div id="force_point">21.714</div>`,
    );
    fs.writeFileSync(
      path.join(snapDir, "raw", "musicdata-001.html"),
      `<table>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m1">Trinity&nbsp;∇urst</a></div><div class="artist">Artist A</div></td>
          <td class="nov"><br></td><td class="adv"><br></td>
          <td class="exh"><img src="rival_mark_per.png"><br>10000000</td>
          <td class="mxm"><br></td>
          <td class="inf"><img src="rival_mark_comp_max.png"><br>9950000</td>
          <td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m2">&Ouml;&lt;3rf10₩</a></div><div class="artist">momocaca</div></td>
          <td class="nov"><br></td><td class="adv"><br></td><td class="exh"><br></td>
          <td class="mxm"><img src="rival_mark_comp.png"><br>9718361</td>
          <td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m3">Pick&nbsp;up,&nbsp;Me!</a></div><div class="artist">Artist B</div></td>
          <td class="nov"><br></td><td class="adv"><br></td>
          <td class="exh"><img src="rival_mark_per.png"><br>10000000</td>
          <td class="mxm"><br></td><td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m4">Zany&nbsp;Arcadia&nbsp;&quot;E&quot;</a></div><div class="artist">Artist C</div></td>
          <td class="nov"><br></td><td class="adv"><br></td><td class="exh"><br></td>
          <td class="mxm"><img src="rival_mark_uc.png"><br>9972568</td>
          <td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m5">Xroni&agrave;l&nbsp;X&eacute;ro(EXIT&nbsp;TUNES)</a></div><div class="artist">camellia</div></td>
          <td class="nov"><br></td><td class="adv"><br></td><td class="exh"><br></td>
          <td class="mxm"><img src="rival_mark_comp.png"><br>9479744</td>
          <td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m6a">朱と碧のランページ</a></div><div class="artist">NU-KO</div></td>
          <td class="nov"><br></td><td class="adv"><br></td>
          <td class="exh"><img src="rival_mark_per.png"><br>10000000</td>
          <td class="mxm"><br></td><td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m6b">朱と碧のランページ</a></div><div class="artist">covered&nbsp;by&nbsp;ReGLOSS</div></td>
          <td class="nov"><br></td><td class="adv"><br></td><td class="exh"><br></td>
          <td class="mxm"><img src="rival_mark_per.png"><br>10000000</td>
          <td class="inf"><br></td><td class="ult"><br></td>
        </tr>
        <tr class="data_col">
          <td><div><a class="detail_pop" href="data_detail.html?music_id=m7">Help&nbsp;me,&nbsp;ERINNNNNN!!&nbsp;-&nbsp;SH&nbsp;Style&nbsp;-</a></div><div class="artist">SOUND&nbsp;HOLIC</div></td>
          <td class="nov"><br></td><td class="adv"><br></td><td class="exh"><br></td><td class="mxm"><br></td>
          <td class="inf"><img src="rival_mark_comp.png"><br>9773013</td>
          <td class="ult"><br></td>
        </tr>
      </table>`,
    );
    fs.writeFileSync(
      path.join(snapDir, "raw", "scores.csv"),
      [
        "楽曲名,難易度,楽曲レベル,クリアランク,スコアグレード,ハイスコア,EXスコア,プレー回数,クリア回数,ULTIMATE CHAIN,PERFECT",
        "Trinity\u00a0∇urst,EXHAUST,17.5,PERFECT,S,10000000,5558,3,3,0,1",
        "Trinity\u00a0∇urst,NABLA,19.4,MAXXIVE COMPLETE,S,9950000,8100,2,2,0,0",
        "Ö<3rf10₩,MAXIMUM,19.3,COMPLETE,AAA,9718361,8277,1,1,0,0",
        "Pick up， Me!,EXHAUST,17.5,PERFECT,S,10000000,5347,2,2,0,1",
        'Zany Arcadia "E",MAXIMUM,19.1,ULTIMATE CHAIN,S,9972568,7138,8,7,1,0',
        "Xroniàl Xéro,MAXIMUM,19.8,COMPLETE,AA,9479744,7557,1,1,0,0",
        "朱と碧のランページ(NU-KO),EXHAUST,17,PERFECT,S,10000000,5619,6,3,1,1",
        "朱と碧のランページ(covered by ReGLOSS),MAXIMUM,17,PERFECT,S,10000000,5900,4,3,0,1",
        "Help me， CODYYYYYY!!,GRAVITY,16,COMPLETE,AAA,9773013,0,1,1,0,0",
      ].join("\n"),
    );

    const parsed = sdvx.parseSnapshot(snapDir, { root: tmp, outRoot: path.join(tmp, "out") });
    assert.equal(parsed.scores.source_mode, "premium_csv");
    assert.equal(parsed.scores.charts.length, 9);
    assert.equal(parsed.scores.charts.filter((c) => c.grade != null).length, 9);

    const byId = new Map(parsed.scores.charts.map((c) => [`${c.music_id}|${c.difficulty}`, c]));
    assert.equal(byId.get("m1|EXH").puc_count, 1);
    assert.equal(byId.get("m1|NBL").ex_score, 8100);
    assert.equal(byId.get("m2|MXM").title, "Ö<3rf10₩");
    assert.equal(byId.get("m2|MXM").ex_score, 8277);
    assert.equal(byId.get("m3|EXH").grade, "S");
    assert.equal(byId.get("m4|MXM").title, 'Zany Arcadia "E"');
    assert.equal(byId.get("m4|MXM").play_count, 8);
    assert.equal(byId.get("m5|MXM").level, 19.8);
    assert.equal(byId.get("m6a|EXH").ex_score, 5619);
    assert.equal(byId.get("m6b|MXM").ex_score, 5900);
    assert.equal(byId.get("m7|GRV").grade, "AAA");
    assert.equal(byId.get("m7|GRV").level, 16);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkDropGuard allows basic_html -> premium_csv chart count transition but rejects charts_with_score drops", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-dropguard-"));
  try {
    const prevPath = path.join(tmp, "latest.scores.json");
    const makeCharts = (total, scored) =>
      Array.from({ length: total }, (_, i) => ({ title: `Song ${i}`, score: i < scored ? 1000 : 0 }));
    fs.writeFileSync(prevPath, JSON.stringify({ charts: makeCharts(1000, 70) }));

    assert.equal(
      checkDropGuard(
        { charts_parsed: 200, charts_with_score: 70, scores: { source_mode: "premium_csv" } },
        prevPath,
      ),
      null,
    );

    const droppedScore = checkDropGuard(
      { charts_parsed: 200, charts_with_score: 10, scores: { source_mode: "premium_csv" } },
      prevPath,
    );
    assert.match(droppedScore, /charts_with_score dropped/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ddr.parseDanRank and parseMusicDetail ignore Lv.14 placeholder and read real .style-panel levels", () => {
  const danHtml = `
    <div class="chapter"><h2><img src="/game/ddr/ddrworld/images/eventdata/midashi_danrank_single.png"></h2></div>
    <table>
      <tr class="data dan_rank_table">
        <td><a href="/game/ddr/ddrworld/eventdata/dan_rank_detail.html?index=1101"><img src="/game/ddr/ddrworld/images/playdata/danrank_1.png"></a></td>
        <td><img src="/game/ddr/ddrworld/images/eventdata/dan_clear.png"></td>
      </tr>
      <tr class="data dan_rank_table">
        <td><a href="/game/ddr/ddrworld/eventdata/dan_rank_detail.html?index=1108"><img src="/game/ddr/ddrworld/images/playdata/danrank_8.png"></a></td>
        <td><img src="/game/ddr/ddrworld/images/eventdata/dan_clear.png"></td>
      </tr>
      <tr class="data dan_rank_table">
        <td><a href="/game/ddr/ddrworld/eventdata/dan_rank_detail.html?index=1109"><img src="/game/ddr/ddrworld/images/playdata/danrank_9.png"></a></td>
        <td><img src="/game/ddr/ddrworld/images/eventdata/dan_no_play.png"></td>
      </tr>
    </table>
    <div class="chapter"><h2><img src="/game/ddr/ddrworld/images/eventdata/midashi_danrank_double.png"></h2></div>
    <table>
      <tr class="data dan_rank_table">
        <td><a href="/game/ddr/ddrworld/eventdata/dan_rank_detail.html?index=2101"><img src="/game/ddr/ddrworld/images/playdata/danrank_1.png"></a></td>
        <td><img src="/game/ddr/ddrworld/images/eventdata/dan_no_play.png"></td>
      </tr>
    </table>
  `;
  assert.deepEqual(ddr.parseDanRank(danHtml), {
    dan_rank: "八段",
    dan_rank_dp: null,
    danRank: "八段",
  });

  const detHtml = `
    <div class="artist-name"> 雪乃イト </div>
    <div class="music-card">
      <div class="diff"><span class="level">Lv.14</span></div>
      <div class="maxcombo"><div class="sub-header">MAX COMBO</div><div class="value">180</div></div>
      <div class="lastplay"><div class="sub-header">LAST PLAY : 2026-06-27 16:43:24</div></div>
      <div class="count-item"><div class="header">PLAY</div><div> 3 </div></div>
      <div class="count-item"><div class="header">CLEAR</div><div> 2 </div></div>
    </div>
    <div class="style-panel">
      <a id="2" href="/game/ddr/ddrworld/playdata/music_detail.html?index=idx1&style=0&difficulty=2">
        <div>DIFFICULT</div>
        <img src="/game/ddr/ddrworld/images/playdata/songdetails_level_10.png" />
      </a>
      <a id="3" href="/game/ddr/ddrworld/playdata/music_detail.html?index=idx1&style=0&difficulty=3">
        <div>EXPERT</div>
        <img src="/game/ddr/ddrworld/images/playdata/songdetails_level_13.png" />
      </a>
      <a id="12" href="/game/ddr/ddrworld/playdata/music_detail.html?index=idx1&style=1&difficulty=2">
        <div>DIFFICULT</div>
        <img src="/game/ddr/ddrworld/images/playdata/songdetails_level_11.png" />
      </a>
    </div>
  `;
  assert.deepEqual(ddr.parseMusicDetail(detHtml), {
    artist: "雪乃イト",
    max_combo: 180,
    last_played_at: "2026-06-27 16:43:24",
    play_count: 3,
    clear_count: 2,
    levels: {
      "SP|DIFFICULT": 10,
      "SP|EXPERT": 13,
      "DP|DIFFICULT": 11,
    },
  });
});
