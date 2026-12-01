import assert from "node:assert/strict";
import test from "node:test";
import {
  extractSongsFromListHtml,
  needsFetch,
  parseDetail,
  parseMusicPage,
  resolveCanonicalId,
} from "../src/games/sdvx.mjs";

const DETAIL_PAST_SCORE_HTML = `
<div class="music_box active" id="novice">
  <div class="jacket_area"><div class="diff" id="diff_nov"><div class="level">6</div></div></div>
  <ul>
    <li><div class="col">ハイスコア</div><div class="cnt">--</div></li>
    <li><div class="col">過去ハイスコア</div><div class="cnt">--</div></li>
    <li><div class="col">EXスコア</div><div class="cnt">--</div></li>
    <li><div class="col">過去EXスコア</div><div class="cnt">--</div></li>
  </ul>
</div>
<div class="music_box" id="advanced">
  <div class="jacket_area"><div class="diff" id="diff_adv"><div class="level">12</div></div></div>
  <ul>
    <li><div class="col">ハイスコア</div><div class="cnt">--</div></li>
    <li><div class="col">過去ハイスコア</div><div class="cnt">--</div></li>
    <li><div class="col">EXスコア</div><div class="cnt">--</div></li>
    <li><div class="col">過去EXスコア</div><div class="cnt">--</div></li>
  </ul>
</div>
<div class="music_box" id="exhaust">
  <div class="jacket_area"><div class="diff" id="diff_exh"><div class="level">17.5</div></div></div>
  <ul>
    <li><div class="col">ハイスコア</div><div class="cnt">0</div></li>
    <li><div class="col">過去ハイスコア</div><div class="cnt">2764140</div></li>
    <li><div class="col">EXスコア</div><div class="cnt">0</div></li>
    <li><div class="col">過去EXスコア</div><div class="cnt">1850</div></li>
  </ul>
</div>
<div class="music_box" id="maximum">
  <div class="jacket_area"><div class="diff" id="diff_mxm"><div class="level">18.6</div></div></div>
  <ul>
    <li><div class="col">ハイスコア</div><div class="cnt">9956201</div></li>
    <li><div class="col">過去ハイスコア</div><div class="cnt">9989488</div></li>
    <li><div class="col">EXスコア</div><div class="cnt">8800</div></li>
    <li><div class="col">過去EXスコア</div><div class="cnt">8907</div></li>
  </ul>
</div>
`;

const LIST_HTML = `
<table>
  <tr class="data_col">
    <td class="music"><div class="title"><a href="/game/sdvx/vii/playdata/musicdata/data_detail.html?music_id=song1" class="detail_pop">双星の冒険録</a></div></td>
    <td class="nov"><img src="rival_mark_no.png"><img src="rival_grade_no.png"><br>0</td>
    <td class="adv"><img src="rival_mark_no.png"><img src="rival_grade_no.png"><br>0</td>
    <td class="exh"><img src="rival_mark_comp.png"><img src="rival_grade_b.png"><br>2764140</td>
    <td class="mxm"><img src="rival_mark_uc.png"><img src="rival_grade_s.png"><br>9989488</td>
    <td class="inf"><br></td>
    <td class="ult"><br></td>
  </tr>
  <tr class="data_col">
    <td class="music"><div class="title"><a href="/game/sdvx/vii/playdata/musicdata/data_detail.html?music_id=locked1" class="detail_pop">Apex of the World</a></div></td>
    <td class="nov"><img src="rival_mark_no.png"><br>0</td>
    <td class="adv"><img src="rival_mark_no.png"><br>0</td>
    <td class="exh"><img src="rival_mark_per.png"><br>10000000</td>
    <td class="mxm"><br></td>
    <td class="inf"><img src="rival_mark_no.png"><br>0</td>
    <td class="ult"><br></td>
  </tr>
</table>
`;

test("parseDetail uses max(ハイスコア, 過去ハイスコア) and max(EXスコア, 過去EXスコア)", () => {
  const charts = parseDetail(DETAIL_PAST_SCORE_HTML);
  assert.equal(charts.NOV.high_score, null);
  assert.equal(charts.EXH.level, 17.5);
  assert.equal(charts.EXH.current_high_score, 0);
  assert.equal(charts.EXH.past_high_score, 2764140);
  assert.equal(charts.EXH.high_score, 2764140);
  assert.equal(charts.EXH.ex_score, 1850);

  assert.equal(charts.MXM.level, 18.6);
  assert.equal(charts.MXM.current_high_score, 9956201);
  assert.equal(charts.MXM.past_high_score, 9989488);
  assert.equal(charts.MXM.high_score, 9989488);
  assert.equal(charts.MXM.ex_score, 8907);
});

test("needsFetch performs 0 detail fetches on steady-state and 1 fetch when 1 song changes or is added", () => {
  const songs = extractSongsFromListHtml(LIST_HTML);
  const parsedSong1 = parseDetail(DETAIL_PAST_SCORE_HTML);

  const meta = {
    song1: {
      title: "双星の冒険録",
      charts: parsedSong1,
      special_locked: false,
      last_list_lamps: songs[0].list_lamps,
    },
    locked1: {
      title: "Apex of the World",
      charts: {
        NOV: { level: 5, high_score: null, ex_score: null },
        ADV: { level: 11, high_score: null, ex_score: null },
        EXH: { level: 17, high_score: 10000000, ex_score: 5206 },
      },
      special_locked: true,
      last_list_lamps: songs[1].list_lamps,
    },
  };

  // Steady state: 0 songs need detail fetch
  assert.deepEqual(
    songs.filter((s) => needsFetch(s, meta[s.music_id])).map((s) => s.music_id),
    [],
  );

  // Add 1 brand new song -> only 1 song fetched
  const withNewSong = [
    ...songs,
    { music_id: "newSong", title: "New Track", list_scores: { NOV: 0, MXM: 0 }, list_lamps: { NOV: "NO PLAY", MXM: "NO PLAY" } },
  ];
  assert.deepEqual(
    withNewSong.filter((s) => needsFetch(s, meta[s.music_id])).map((s) => s.music_id),
    ["newSong"],
  );

  // Update 1 score on existing song -> only that song fetched
  const updatedScore = structuredClone(songs);
  updatedScore[0].list_scores.MXM = 9991234;
  assert.deepEqual(
    updatedScore.filter((s) => needsFetch(s, meta[s.music_id])).map((s) => s.music_id),
    ["song1"],
  );

  // Update lamp only (same score) -> only that song fetched
  const updatedLamp = structuredClone(songs);
  updatedLamp[0].list_lamps.MXM = "PUC";
  assert.deepEqual(
    updatedLamp.filter((s) => needsFetch(s, meta[s.music_id])).map((s) => s.music_id),
    ["song1"],
  );

  // Unlock special chart & play it -> locked1 fetched
  const unlocked = structuredClone(songs);
  unlocked[1].list_scores.INF = 9800000;
  unlocked[1].list_lamps.INF = "COMP";
  assert.deepEqual(
    unlocked.filter((s) => needsFetch(s, meta[s.music_id])).map((s) => s.music_id),
    ["locked1"],
  );
});

test("SDVX canonical ID resolution preserves stable music_id and unplayed levels across Konami token rotations", () => {
  const meta = {
    schema_version: 2,
    updated_at: "2026-11-18T19:22:28+09:00",
    songs: {
      c_song1: {
        title: "双星の冒険録",
        artist: "森羅万象",
        charts: {
          NOV: { level: 6, high_score: null, ex_score: null },
          ADV: { level: 12, high_score: null, ex_score: null },
          EXH: { level: 17, high_score: 2764140, ex_score: 1850 },
          MXM: { level: 18, high_score: 9989488, ex_score: 8907 },
        },
      },
      c_regloss: {
        title: "朱と碧のランページ",
        artist: "covered by 儒烏風亭らでん(ReGLOSS)",
        charts: {
          NOV: { level: 4, high_score: null, ex_score: null },
          ADV: { level: 11, high_score: null, ex_score: null },
          EXH: { level: 14, high_score: null, ex_score: null },
          MXM: { level: 17, high_score: 10000000, ex_score: 5900 },
        },
      },
      c_nuko: {
        title: "朱と碧のランページ",
        artist: "NU-KO",
        charts: {
          NOV: { level: 5, high_score: null, ex_score: null },
          ADV: { level: 13, high_score: null, ex_score: null },
          EXH: { level: 17, high_score: 10000000, ex_score: 5619 },
        },
      },
    },
  };

  // Test direct resolution
  assert.equal(
    resolveCanonicalId(meta, "双星の冒険録", "森羅万象", "rotated_token_A"),
    "c_song1",
  );
  assert.equal(
    resolveCanonicalId(meta, "朱と碧のランページ", "covered by 儒烏風亭らでん(ReGLOSS)", "rotated_token_B"),
    "c_regloss",
  );
  assert.equal(
    resolveCanonicalId(meta, "朱と碧のランページ", "NU-KO", "rotated_token_C"),
    "c_nuko",
  );
  // Brand new song not in meta falls back to rawId
  assert.equal(
    resolveCanonicalId(meta, "Brand New Song", "Artist X", "brand_new_token"),
    "brand_new_token",
  );

  // Test parseMusicPage with rotated tokens in HTML
  const rotatedHtml = `
  <table>
    <tr class="data_col">
      <td class="music">
        <div class="title"><a href="/game/sdvx/vii/playdata/musicdata/data_detail.html?music_id=rotated_token_A" class="detail_pop">双星の冒険録</a></div>
        <div class="artist">森羅万象</div>
      </td>
      <td class="nov"><img src="rival_mark_no.png"><br>0</td>
      <td class="adv"><img src="rival_mark_no.png"><br>0</td>
      <td class="exh"><img src="rival_mark_comp.png"><br>2764140</td>
      <td class="mxm"><img src="rival_mark_uc.png"><br>9989488</td>
    </tr>
    <tr class="data_col">
      <td class="music">
        <div class="title"><a href="/game/sdvx/vii/playdata/musicdata/data_detail.html?music_id=rotated_token_B" class="detail_pop">朱と碧のランページ</a></div>
        <div class="artist">covered by 儒烏風亭らでん(ReGLOSS)</div>
      </td>
      <td class="nov"><img src="rival_mark_no.png"><br>0</td>
      <td class="adv"><img src="rival_mark_no.png"><br>0</td>
      <td class="exh"><img src="rival_mark_no.png"><br>0</td>
      <td class="mxm"><img src="rival_mark_per.png"><br>10000000</td>
    </tr>
  </table>
  `;

  const charts = parseMusicPage(rotatedHtml, meta);
  assert.equal(charts.length, 8);

  // Verify song 1 charts have stable canonical music_id and unplayed levels
  const s1Nov = charts.find((c) => c.title === "双星の冒険録" && c.difficulty === "NOV");
  const s1Mxm = charts.find((c) => c.title === "双星の冒険録" && c.difficulty === "MXM");
  assert.equal(s1Nov.music_id, "c_song1");
  assert.equal(s1Nov.level, 6); // unplayed level retained!
  assert.equal(s1Nov.score, 0);

  assert.equal(s1Mxm.music_id, "c_song1");
  assert.equal(s1Mxm.level, 18);
  assert.equal(s1Mxm.score, 9989488);

  // Verify duplicate title resolved correctly by artist
  const reglossNov = charts.find(
    (c) => c.title === "朱と碧のランページ" && c.difficulty === "NOV",
  );
  assert.equal(reglossNov.music_id, "c_regloss");
  assert.equal(reglossNov.level, 4); // ReGLOSS NOV is 4, not NU-KO NOV 5
});
