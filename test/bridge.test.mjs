import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isOriginAllowed, startBridgeServer } from "../src/server/bridge.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function htmlWithState(state, body = "<div>OK</div>") {
  const userstatus = { region: "JP", state };
  return `<!doctype html><html><body>${body}<script>ea_common_template.userstatus=${JSON.stringify(userstatus)};</script></body></html>`;
}

async function runMockCollector(baseUrl, runId, handler) {
  let nextBody = { runId };
  while (true) {
    const res = await fetch(`${baseUrl}/api/collector/next`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://p.eagate.573.jp" },
      body: JSON.stringify(nextBody),
    });
    const cmd = await res.json();
    assert.equal(cmd.ok, true);
    if (cmd.action === "wait") {
      await new Promise((r) => setTimeout(r, 30));
      nextBody = { runId };
      continue;
    }
    if (cmd.action === "done") return cmd.summary;
    if (cmd.action === "fetch") {
      const result = handler(cmd.task);
      nextBody = { runId, taskId: cmd.task.taskId, result };
    }
  }
}

test("isOriginAllowed restricts loopback bridge to Konami, extensions, and self", () => {
  assert.equal(isOriginAllowed(undefined, 7573), true);
  assert.equal(isOriginAllowed("https://p.eagate.573.jp", 7573), true);
  assert.equal(isOriginAllowed("chrome-extension://abcdefghijklmnop", 7573), true);
  assert.equal(isOriginAllowed("http://127.0.0.1:7573", 7573), true);
  assert.equal(isOriginAllowed("https://evil.example.com", 7573), false);
  assert.equal(isOriginAllowed("http://127.0.0.1:9999", 7573), false);
});

test("bridge rejects forbidden Origin with HTTP 403", async () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-bridge-cors-"));
  const bridge = await startBridgeServer({ root: ROOT, outRoot, port: 0 });
  try {
    const res = await fetch(`http://127.0.0.1:${bridge.port}/api/status`, {
      headers: { Origin: "https://evil.example.com" },
    });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  } finally {
    await bridge.close();
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("bridge end-to-end scrape writes snapshot, latest.json, and status.json", async () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-bridge-ok-"));
  const prodMetaPath = path.join(ROOT, "data", "jubeat", "chart-meta.json");
  const prodMetaMtimeBefore = fs.existsSync(prodMetaPath) ? fs.statSync(prodMetaPath).mtimeMs : null;
  const bridge = await startBridgeServer({
    root: ROOT,
    outRoot,
    port: 0,
    prequeuedRunOptions: { only: ["jubeat"] },
    connectTimeoutMs: 5000,
    log: () => {},
  });

  try {
    const baseUrl = `http://127.0.0.1:${bridge.port}`;
    const startRes = await fetch(`${baseUrl}/api/runs/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://p.eagate.573.jp" },
      body: "{}",
    });
    const started = await startRes.json();
    assert.equal(started.ok, true);
    assert.equal(started.alreadyRunning, true);

    const summary = await runMockCollector(baseUrl, started.runId, (task) => {
      if (task.url.includes("index.html")) {
        return {
          ok: true,
          status: 200,
          url: task.url,
          html: htmlWithState(
            { login: true, eapass: true, course: { eaBASIC: true }, playdata: true },
            `<p class="player_name">TESTUSER</p><p class="rival_id">ライバルID<span>00000000000001</span></p><p class="total">TOTAL jubility<span>4574.6</span></p>`,
          ),
        };
      }
      if (task.url.includes("music_detail")) {
        return {
          ok: true,
          status: 200,
          url: task.url,
          html: htmlWithState(
            { login: true, eapass: true, course: { eaBASIC: true }, playdata: true },
            `<div id="music_score"><div><table>
              <tr><th><img src="/game/jubeat/beyond/images/playdata/msc_dif_txt_00_2.png"></th><th>LEVEL:10.4</th></tr>
              <tr><td>MUSIC RATE</td><td>97.2%</td></tr>
            </table></div></div>`,
          ),
        };
      }
      return {
        ok: true,
        status: 200,
        url: task.url,
        html: htmlWithState(
          { login: true, eapass: true, course: { eaBASIC: true }, playdata: true },
          `<table><tr>
            <td><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=85542558"><img src="jk.gif"></a></td>
            <td><span><a href="/game/jubeat/beyond/playdata/music_detail.html?mid=85542558">archive::zip</a></span></td>
            <td>-<div class="fc0"><img src="rating_no.png"></div></td>
            <td>-<div class="fc0"><img src="rating_no.png"></div></td>
            <td>959392<div class="fc0"><img src="rating_6.png"></div></td>
          </tr></table>`,
        ),
      };
    });

    assert.equal(summary.exitCode, 0);
    assert.equal(summary.results[0].status, "ok");
    assert.equal(summary.results[0].charts_with_score, 1);

    const latest = JSON.parse(fs.readFileSync(path.join(outRoot, "jubeat", "latest.scores.json"), "utf8"));
    assert.equal(latest.player_id, "00000000000001");
    assert.equal(latest.charts[0].difficulty, "EXT");
    assert.equal(latest.charts[0].score, 959392);
    assert.equal(latest.charts[0].level, 10.4);
    assert.equal(latest.charts[0].music_rate, 97.2);
    assert.equal(fs.existsSync(path.join(outRoot, "_data", "jubeat", "chart-meta.json")), true);
    const prodMetaMtimeAfter = fs.existsSync(prodMetaPath) ? fs.statSync(prodMetaPath).mtimeMs : null;
    assert.equal(prodMetaMtimeAfter, prodMetaMtimeBefore);

    const statusDoc = JSON.parse(fs.readFileSync(path.join(outRoot, "status.json"), "utf8"));
    assert.equal(statusDoc.auth.status, "ok");
    assert.equal(statusDoc.games.jubeat.last_status, "ok");
  } finally {
    await bridge.close();
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});

test("bridge aborts run with exitCode 10 when preflight detects login_expired", async () => {
  const outRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bemani-bridge-auth-"));
  const bridge = await startBridgeServer({
    root: ROOT,
    outRoot,
    port: 0,
    prequeuedRunOptions: { only: ["sdvx"] },
    connectTimeoutMs: 5000,
    log: () => {},
  });

  try {
    const baseUrl = `http://127.0.0.1:${bridge.port}`;
    const summary = await runMockCollector(baseUrl, bridge.prequeuedRun.id, () => ({
      ok: true,
      status: 200,
      url: "https://p.eagate.573.jp/gate/p/login.html",
      html: htmlWithState({ login: false, eapass: null, playdata: false }),
    }));
    assert.equal(summary.exitCode, 10);
    assert.equal(summary.auth.status, "login_expired");
    const statusDoc = JSON.parse(fs.readFileSync(path.join(outRoot, "status.json"), "utf8"));
    assert.equal(statusDoc.auth.status, "login_expired");
  } finally {
    await bridge.close();
    fs.rmSync(outRoot, { recursive: true, force: true });
  }
});
