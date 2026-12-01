import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { decodeHtml } from "../src/core/html.mjs";
import * as ddr from "../src/games/ddr.mjs";
import * as iidx from "../src/games/iidx.mjs";
import * as jubeat from "../src/games/jubeat.mjs";
import * as popn from "../src/games/popn.mjs";
import * as sdvx from "../src/games/sdvx.mjs";

test("decodeHtml decodes Konami song title entities", () => {
  assert.equal(decodeHtml("&Oslash;VER《Δ》"), "ØVER《Δ》");
  assert.equal(decodeHtml("Quetzalc&oacute;retl &amp; &infin;"), "Quetzalcóretl & ∞");
});

test("SDVX profile parser extracts dynamic player_id and stats", () => {
  const html = `
    <div id="player_id">SV-0000-0001</div>
    <div id="player_name"><p>TITLE</p><p>TESTUSER</p></div>
    <div id="force_point">21.714</div>
    <div>プレー回数</div><div class="profile_cnt">379回</div>
    <div class="profile_skillname_vl">暴龍天</div>
  `;
  const p = sdvx.parseProfile(html);
  assert.equal(p.player_id, "SV-0000-0001");
  assert.equal(p.player_name, "TESTUSER");
  assert.equal(p.volforce, 21.714);
  assert.equal(p.play_count, 379);
  assert.equal(p.skill_level, "暴龍天");
});

test("IIDX status parser ignores menu DJ NAME変更 and reads real DJ NAME and dan_rank", () => {
  const html = `
    <li><a href="#">DJ NAME変更</a></li>
    <table>
      <tr><td>DJ NAME</td><td>PLAYER</td></tr>
      <tr><td>所属エリア</td><td>東京</td></tr>
      <tr><td>IIDX ID</td><td>1234-5678</td></tr>
      <tr><td>プレー回数</td><td>25回</td></tr>
    </table>
    <div class="dj-rank">
      <div class="cat-name">段位認定</div>
      <div class="rank-cat"><div><span>SP</span></div><div>九段</div></div>
      <div class="rank-cat"><div><span>DP</span></div><div>--</div></div>
    </div>
  `;
  const p = iidx.parseStatus(html);
  assert.equal(p.dj_name, "PLAYER");
  assert.equal(p.iidx_id, "1234-5678");
  assert.equal(p.play_count, 25);
  assert.equal(p.area, "東京");
  assert.equal(p.dan_rank, "九段");
  assert.equal(p.danRank, "九段");
  assert.equal(p.dan_rank_dp, null);
});

test("pop'n parser reads profile, play_count, genre/artist, mu_lv levels, and enriches snapshot", () => {
  const html = `
    <ul>
      <li><p>◆プレーヤー名</p><div>ＰＬＡＹＥＲ</div></li>
      <li><p>◆ポプともID</p><div>1111-2222-3333</div></li>
      <li><p>◆ポップンクラス</p><div id="popnclass"><img src="popclass7.png"/><br />145.63</div></li>
      <li>
        <div>◆各モードプレー数</div>
        <p class="m_normal">NORMAL</p><div>128</div>
        <p class="m_extra">EXTRA</p><div>16</div>
        <p class="m_time10">TIME PLAY(10分)</p><div>0</div>
        <p class="m_time16">TIME PLAY(16分)</p><div>5</div>
      </li>
    </ul>
  `;
  const p = popn.parseIndex(html);
  assert.equal(p.player_name, "ＰＬＡＹＥＲ");
  assert.equal(p.player_id, "1111-2222-3333");
  assert.equal(p.popn_class, 145.63);
  assert.equal(p.play_count, 149);

  const lvHtml = `
    <ul class="mu_list_lv_table">
      <li class="st_th"><div>楽曲</div><div>種類</div><div>Lv</div><div>リザルト</div></li>
      <li>
        <div><a href="/game/popn/popn29/playdata/mu_detail.html?no=abc123">ラキラキ</a><p style="font-size:70%;">ラッキーテクノ</p></div>
        <div>EX</div>
        <div>43</div>
        <div><img src="meda_f.png"><img src="rank_a2.png"><p>92126</p></div>
      </li>
    </ul>
  `;
  const parsedLv = popn.parseMuLvPage(lvHtml, 43);
  assert.equal(parsedLv.hasTable, true);
  assert.deepEqual(parsedLv.rows, [
    {
      music_no: "abc123",
      title: "ラキラキ",
      genre: "ラッキーテクノ",
      difficulty: "EX",
      level: 43,
    },
  ]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-popn-lv-"));
  try {
    const snapDir = path.join(tmp, "out", "popn", "snapshots", "2026-11-18T00-00-00+09-00");
    fs.mkdirSync(path.join(snapDir, "raw"), { recursive: true });
    fs.writeFileSync(path.join(snapDir, "raw", "index.html"), html);
    fs.writeFileSync(
      path.join(snapDir, "raw", "mu-000.html"),
      `<ul class="mu_list_table"><li>
        <div><a href="/game/popn/popn29/playdata/mu_detail.html?no=abc123&back=mu_top">ラキラキ</a><br /><p style="font-size:70%;">ラッキーテクノ</p><p style="font-size:70%;">Mutsuhiko Izumi</p></div>
        <div><img src="medal/meda_none.png"><img src="medal/rank_none.png"><p>-</p></div>
        <div><img src="medal/meda_none.png"><img src="medal/rank_none.png"><p>0</p></div>
        <div><img src="medal/meda_none.png"><img src="medal/rank_none.png"><p>0</p></div>
        <div><img src="medal/meda_none.png"><img src="medal/rank_none.png"><p>0</p></div>
        <div><img src="medal/meda_f.png"><img src="medal/rank_a2.png"><p>92126</p></div>
      </li></ul>`,
    );
    const metaPath = path.join(tmp, "popn-meta.json");
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        schema_version: 1,
        bootstrapped: true,
        songs: {
          [popn.songMetaKey("ラキラキ", "ラッキーテクノ")]: {
            title: "ラキラキ",
            genre: "ラッキーテクノ",
            levels: { EX: 43 },
          },
        },
      }),
    );
    const res = popn.parseSnapshot(snapDir, { root: tmp, metaPath });
    assert.equal(res.scores.profile.play_count, 149);
    assert.equal(res.scores.charts.length, 4);
    const ex = res.scores.charts.find((c) => c.difficulty === "EX");
    assert.equal(ex.genre, "ラッキーテクノ");
    assert.equal(ex.artist, "Mutsuhiko Izumi");
    assert.equal(ex.level, 43);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("jubeat parser preserves BSC/ADV/EXT column alignment when BSC & ADV are unplayed", () => {
  const indexHtml = `
    <p class="player_name level6">TESTUSER</p>
    <p class="rival_id">ライバルID<span>00000000000001</span></p>
    <p class="total">TOTAL jubility<span>4574.6</span></p>
  `;
  const p = jubeat.parseIndex(indexHtml);
  assert.equal(p.player_name, "TESTUSER");
  assert.equal(p.player_id, "00000000000001");
  assert.equal(p.jubility, 4574.6);

  const listHtml = `
    <table>
      <tr>
        <td><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=85542558"><img src="jk.gif"></a></td>
        <td><span><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=85542558">archive::zip</a></span></td>
        <td>-<div class="fc0"><img src="rating_no.png"></div></td>
        <td>-<div class="fc0"><img src="rating_no.png"></div></td>
        <td>959392<div class="fc0"><img src="rating_6.png"></div></td>
      </tr>
      <tr>
        <td><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=49736118"><img src="jk2.gif"></a></td>
        <td><span><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=49736118">Wow Wow VENUS</a></span></td>
        <td>1000000<div class="fc1"><img src="rating_8.png"></div></td>
        <td>986317<div class="fc1"><img src="rating_7.png"></div></td>
        <td>948525<div class="fc0"><img src="rating_5.png"></div></td>
      </tr>
      <tr>
        <td><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=16580492"><img src="jk3.gif"></a></td>
        <td><span><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=16580492">Garakuta Doll Play</a></span></td>
        <td>-<div class="fc0"><img src="rating_no.png"></div></td>
        <td>513774<div class="fc0"><img src="rating_1.png"></div></td>
        <td>946085<div class="fc0"><img src="rating_5.png"></div></td>
      </tr>
    </table>
  `;
  const charts = jubeat.parseMusicPage(listHtml);
  assert.equal(charts.length, 6);
  assert.deepEqual(charts[0], {
    title: "archive::zip",
    music_id: "85542558",
    difficulty: "EXT",
    level: null,
    score: 959392,
    lamp: "CLEAR",
    rating: "6",
    music_rate: null,
    ex_score: null,
  });
  assert.equal(charts[1].difficulty, "BSC");
  assert.equal(charts[1].lamp, "EXCELLENT");
  assert.equal(charts[2].difficulty, "ADV");
  assert.equal(charts[2].lamp, "FULL COMBO");
  assert.equal(charts[4].title, "Garakuta Doll Play");
  assert.equal(charts[4].difficulty, "ADV");
  assert.equal(charts[4].score, 513774);
  assert.equal(charts[4].lamp, "FAILED");
  assert.equal(charts[5].lamp, "CLEAR");

  const detailHtml = `
    <div id="music_score">
      <div><table>
        <tr><th><img src="/game/jubeat/beyond/images/playdata/msc_dif_txt_00_1.png"></th><th>LEVEL:9.5</th></tr>
        <tr><td>MUSIC RATE</td><td>98.4%</td></tr>
      </table></div>
    </div>
  `;
  assert.deepEqual(jubeat.parseDetail(detailHtml), {
    ADV: { level: 9.5, music_rate: 98.4 },
  });
});

test("DDR parser extracts per-chart flare fields and parses flare_data target tables", () => {
  const html = `
    <li class="link_event02"><span>フレアスキル</span></li>
    <li class="link_event07"><span>EXTRA SAVIOR</span></li>
    <div class="status-item wide">
      <div class="status-label">DANCER NAME</div>
      <div class="status-data name">TESTUSER</div>
    </div>
    <div class="status-item">
      <div class="status-label">DDR-CODE</div>
      <div class="status-data">10000001</div>
    </div>
    <div class="status-item">
      <div class="status-label">総プレー回数</div>
      <div class="status-data">26回</div>
    </div>
    <div class="total-flare-skill-value rank-5">26475</div>
    <div class="total-flare-skill-value rank-0">0</div>
  `;
  const p = ddr.parseIndex(html);
  assert.equal(p.player_name, "TESTUSER");
  assert.equal(p.player_id, "10000001");
  assert.equal(p.play_count, 26);
  assert.equal(p.flare_skill, 26475);
  assert.equal(p.flare_skill_dp, 0);

  const listHtml = `
    <div class="music-card">
      <div class="chart">
        <a href="/game/ddr/ddrworld/playdata/music_detail.html?index=idx1&style=0"><div class="music-name">アイスクリームマジック</div></a>
      </div>
      <div class="playdata">
        <div class="rank DIFFICULT">
          <div class="data">
            <a href="music_detail.html?index=idx1&style=0&difficulty=2">
              <div class="data_score">959370</div>
              <div class="data_rank"><img src="/game/ddr/ddrworld/images/playdata/rank_s_aa_p.png"></div>
              <div class="data_clearkind"><img src="/game/ddr/ddrworld/images/playdata/cl_clear.png"></div>
              <div class="data_flareskill">400</div>
              <div class="data_flarerank"><img src="/game/ddr/ddrworld/images/playdata/flare_vi.png"></div>
            </a>
          </div>
        </div>
      </div>
    </div>
  `;
  const charts = ddr.parseMusicList(listHtml, "SP");
  assert.equal(charts.length, 1);
  assert.equal(charts[0].flare_skill, 400);
  assert.equal(charts[0].flare_rank, "vi");

  const flareHtml = `
    <table class="table-ui compact theme-classic">
      <tbody>
        <tr class="data">
          <td class="chart">
            <a href="/game/ddr/ddrworld/playdata/music_detail.html?index=idx1&style=0&difficulty=2">
              <div><div class="music-name">アイスクリームマジック</div><div class="diff DIFFICULT">DIFFICULT <div class="level">Lv.11</div></div></div>
            </a>
          </td>
          <td class="skill-value">400</td>
          <td class="flare-rank"><img src="/game/ddr/ddrworld/images/playdata/flare_vi.png"></td>
        </tr>
      </tbody>
    </table>
    <table class="table-ui compact theme-white"><tbody></tbody></table>
    <table class="table-ui compact theme-gold"><tbody></tbody></table>
  `;
  const targets = ddr.parseFlareData(flareHtml, "SP");
  assert.deepEqual(targets.classic, [
    {
      title: "アイスクリームマジック",
      music_index: "idx1",
      style: "SP",
      difficulty: "DIFFICULT",
      level: 11,
      flare_skill: 400,
      flare_rank: "vi",
    },
  ]);
  assert.deepEqual(targets.white, []);
  assert.deepEqual(targets.gold, []);
});

test("IIDX bingo parser extracts master, active cards, tasks, and bingo lines", () => {
  const indexHtml = `
    <div id="bingo" class="frame">
      <div class="master-list">
        <table>
          <tr><th>現在の師匠</th><th>師匠からのビンゴカード</th></tr>
          <tr>
            <td><a href="/game/2dx/34/djdata/rival/rival_status.html?rival=abc">MASTER_DJ</a></td>
            <td><div class="submit_btn"><a href="/game/2dx/34/rival/bingo/card.html?type=0">確認する</a></div></td>
          </tr>
        </table>
      </div>
    </div>
  `;
  const idx = iidx.parseBingoIndex(indexHtml);
  assert.equal(idx.master_name, "MASTER_DJ");
  assert.deepEqual(idx.active_cards, [{ type: 0, href: "/game/2dx/34/rival/bingo/card.html?type=0" }]);

  const cardHtml = `
    <div id="bingo-edit" class="frame">
      <span>師匠からのビンゴカード</span>
      <div class="bingo-table">
        <table class="cell-3">
          <tr><td class="bingo">1</td><td class="bingo">2</td><td class="bingo">3</td></tr>
          <tr><td  >4</td><td class="bingo">5</td><td  >6</td></tr>
          <tr><td  >7</td><td  >8</td><td class="bingo">9</td></tr>
        </table>
      </div>
      <div class="bingo-music">
        <table>
          <tr><th>番号</th><th>楽曲名</th><th>譜面</th><th>難易度</th><th>クリアタイプ</th><th>ステータス</th></tr>
          <tr><td>1</td><td>5.1.1.</td><td>SP ANOTHER</td><td>10</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>達成</td></tr>
          <tr><td>2</td><td>bass 2 bass</td><td>SP ANOTHER</td><td>10</td><td><img src="/game/2dx/34/images/score_icon/clflg4.gif" /></td><td>達成</td></tr>
          <tr><td>3</td><td>Flash Back 90's</td><td>SP ANOTHER</td><td>10</td><td><img src="/game/2dx/34/images/score_icon/clflg3.gif" /></td><td>達成</td></tr>
          <tr><td>4</td><td>MAX LOVE</td><td>SP ANOTHER</td><td>10</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>未達成</td></tr>
          <tr><td>5</td><td>Acid Pumper</td><td>SP ANOTHER</td><td>11</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>達成</td></tr>
          <tr><td>6</td><td>532nm</td><td>SP ANOTHER</td><td>11</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>未達成</td></tr>
          <tr><td>7</td><td>Beyond The Earth</td><td>SP ANOTHER</td><td>11</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>未達成</td></tr>
          <tr><td>8</td><td>Routing</td><td>SP ANOTHER</td><td>11</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>未達成</td></tr>
          <tr><td>9</td><td>Xepher</td><td>SP ANOTHER</td><td>11</td><td><img src="/game/2dx/34/images/score_icon/clflg5.gif" /></td><td>達成</td></tr>
        </table>
      </div>
    </div>
  `;
  const card = iidx.parseBingoCard(cardHtml, { type: 0 });
  assert.equal(card.type, 0);
  assert.equal(card.title, "師匠からのビンゴカード");
  assert.equal(card.size, 3);
  assert.equal(card.cleared_count, 5);
  assert.equal(card.total_count, 9);
  assert.equal(card.bingo_lines, 2); // top row (1,2,3) + main diagonal (1,5,9)
  assert.equal(card.tasks[0].target_lamp, "HARD CLEAR");
  assert.equal(card.tasks[0].cleared, true);
  assert.equal(card.tasks[3].cleared, false);
  assert.equal(card.tasks[3].status, "未達成");

  assert.equal(
    iidx.parseBingoCard(`<div class="frame error">データがみつかりません。</div>`, { type: 1 }),
    null,
  );
});
