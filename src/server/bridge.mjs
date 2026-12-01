import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { EXIT_CODES } from "../core/classify.mjs";
import { nowJst, readJson } from "../core/html.mjs";
import { runScrapePipeline } from "../core/pipeline.mjs";

const ALLOWED_EXACT_ORIGINS = new Set(["https://p.eagate.573.jp"]);

export function isOriginAllowed(origin, actualPort) {
  if (!origin) return true;
  if (ALLOWED_EXACT_ORIGINS.has(origin)) return true;
  if (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://")) {
    return true;
  }
  if (
    actualPort != null &&
    (origin === `http://127.0.0.1:${actualPort}` || origin === `http://localhost:${actualPort}`)
  ) {
    return true;
  }
  return false;
}

function applyCors(req, res, actualPort) {
  const origin = req.headers.origin;
  if (!isOriginAllowed(origin, actualPort)) return false;
  res.setHeader("Access-Control-Allow-Origin", origin || "https://p.eagate.573.jp");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Access-Control-Allow-Private-Network", "true");
  res.setHeader("Vary", "Origin");
  return true;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(obj));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > 32 * 1024 * 1024) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function buildCollectorScript(actualPort) {
  return `(() => {
  if (window.__bemaniCollectorRunning) {
    console.log("[bemani-scraper] Collector already running");
    return;
  }
  if (location.hostname !== "p.eagate.573.jp") {
    alert("Please open https://p.eagate.573.jp/ and sign in first, then run BEMANI Scraper.");
    return;
  }
  const BASE = "http://127.0.0.1:${actualPort}";
  window.__bemaniCollectorRunning = true;
  window.__bemaniCollectorDone = false;

  const pill = document.createElement("div");
  pill.id = "bemani-scraper-pill";
  Object.assign(pill.style, {
    position: "fixed",
    right: "16px",
    bottom: "16px",
    zIndex: "2147483647",
    background: "#111827",
    color: "#f9fafb",
    padding: "10px 14px",
    borderRadius: "10px",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: "12px",
    boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
    border: "1px solid #374151",
    maxWidth: "360px",
  });
  const setText = (msg, accent = "#93c5fd") => {
    pill.textContent = msg;
    pill.style.borderColor = accent;
  };
  document.body.appendChild(pill);
  setText("BEMANI Scraper: connecting...");

  const run = async () => {
    try {
      const startRes = await fetch(BASE + "/api/runs/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const startData = await startRes.json();
      if (!startData.ok) throw new Error(startData.error || "failed to start run");
      const runId = startData.runId;
      let nextBody = { runId };
      let count = 0;

      while (true) {
        const res = await fetch(BASE + "/api/collector/next", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextBody),
        });
        const cmd = await res.json();
        if (!cmd.ok) throw new Error(cmd.error || "bridge error");

        if (cmd.action === "wait") {
          await new Promise((r) => setTimeout(r, cmd.retryMs || 250));
          nextBody = { runId };
          continue;
        }
        if (cmd.action === "done") {
          window.__bemaniLastSummary = cmd.summary;
          window.__bemaniCollectorDone = true;
          const ok = cmd.summary?.exitCode === 0;
          const label = ok
            ? "Done: " + (cmd.summary.results || []).map((r) => r.game + "=" + r.status).join(", ")
            : "Stopped (" + (cmd.summary?.auth?.status || "exit " + cmd.summary?.exitCode) + ")";
          setText("BEMANI Scraper: " + label, ok ? "#34d399" : "#f87171");
          setTimeout(() => pill.remove(), 8000);
          return;
        }
        if (cmd.action === "fetch") {
          count++;
          const gameLabel = cmd.progress?.game || "preflight";
          setText("BEMANI Scraper: " + gameLabel + " (#" + count + ")");
          const t = cmd.task;
          let result;
          try {
            const init = {
              credentials: "include",
              cache: "no-store",
              method: t.method || "GET",
              referrer: t.referrer || location.href,
              headers: t.headers || {},
            };
            if (t.body != null) init.body = t.body;
            const fRes = await fetch(t.url, init);
            result = {
              ok: fRes.ok,
              status: fRes.status,
              url: fRes.url,
              html: await fRes.text(),
            };
          } catch (err) {
            result = {
              ok: false,
              status: 0,
              url: t.url,
              html: "",
              error: String(err && err.message ? err.message : err),
            };
          }
          nextBody = { runId, taskId: t.taskId, result };
        }
      }
    } catch (err) {
      setText("BEMANI Scraper error: " + (err && err.message ? err.message : err), "#f87171");
      setTimeout(() => pill.remove(), 10000);
    } finally {
      window.__bemaniCollectorRunning = false;
    }
  };
  run();
})();
`;
}

function buildHomeHtml(actualPort, statusDoc) {
  const bookmarklet = `javascript:(()=>{const s=document.createElement('script');s.src='http://127.0.0.1:${actualPort}/collector.js?t='+Date.now();document.head.appendChild(s);})()`;
  const escapedStatus = JSON.stringify(statusDoc || { note: "No scrape runs yet" }, null, 2)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <title>BEMANI Scraper Bridge (127.0.0.1:${actualPort})</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 760px; margin: 36px auto; padding: 0 20px; line-height: 1.6; color: #111827; }
    code, pre { background: #f3f4f6; border-radius: 6px; padding: 2px 6px; font-size: 13px; }
    pre { padding: 14px; overflow: auto; }
    a.btn { display: inline-block; background: #2563eb; color: #fff; padding: 10px 16px; border-radius: 8px; text-decoration: none; font-weight: 600; }
    .box { border: 1px solid #e5e7eb; border-radius: 10px; padding: 16px 18px; margin: 16px 0; }
  </style>
</head>
<body>
  <h1>BEMANI Scraper 本機接收端</h1>
  <p>Listening on <code>http://127.0.0.1:${actualPort}</code></p>
  <div class="box">
    <h2>方法 A：Chrome Extension（推薦，支援一鍵與每日自動執行）</h2>
    <ol>
      <li>打開 <code>chrome://extensions</code>，開啟右上角「開發人員模式」。</li>
      <li>點「載入未封裝項目」，選擇本專案的 <code>extension/</code> 資料夾。</li>
      <li>平常在 Chrome 登入 <a href="https://p.eagate.573.jp/" target="_blank">p.eagate.573.jp</a>，點 Extension 即可抓取或開啟每日定時。</li>
    </ol>
  </div>
  <div class="box">
    <h2>方法 B：Bookmarklet（Safari / Firefox / 任意瀏覽器適用）</h2>
    <p>把下方按鈕拖曳到瀏覽器書籤列。登入 <code>p.eagate.573.jp</code> 後點一下書籤即可開始抓取：</p>
    <p><a class="btn" href="${bookmarklet}">BEMANI Scrape</a></p>
  </div>
  <div class="box">
    <h2>目前狀態（out/status.json）</h2>
    <pre>${escapedStatus}</pre>
  </div>
</body>
</html>`;
}

export async function startBridgeServer({
  root,
  outRoot,
  port = 7573,
  defaultRunOptions = {},
  prequeuedRunOptions = null,
  connectTimeoutMs = null,
  log = console.error,
}) {
  let runSeq = 0;
  let taskSeq = 0;
  let currentRun = null;
  let lastSummary = null;
  let pendingTrigger = null;

  function readStatusDoc() {
    const p = path.join(outRoot, "status.json");
    if (!fs.existsSync(p)) return null;
    try {
      return readJson(p);
    } catch {
      return null;
    }
  }

  function startRun(runOptions = {}) {
    if (currentRun && !currentRun.settled) {
      return { runId: currentRun.id, alreadyRunning: true, run: currentRun };
    }

    const id = `run-${++runSeq}-${Date.now()}`;
    const queue = [];
    const inFlight = new Map();
    const waiters = [];
    let collectorConnected = false;
    let connectTimer = null;

    const runObj = {
      id,
      startedAt: nowJst(),
      settled: false,
      summary: null,
      progress: { stage: "starting", game: null, count: 0 },
      collectorConnected: false,
      markConnected() {
        collectorConnected = true;
        runObj.collectorConnected = true;
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
      },
      notifyWaiters() {
        while (waiters.length > 0) {
          const w = waiters.shift();
          w();
        }
      },
      abortPending(reason) {
        while (queue.length > 0) {
          const t = queue.shift();
          t.resolve({ ok: false, status: 0, url: t.url, html: "", error: reason });
        }
        for (const [tid, t] of inFlight.entries()) {
          clearTimeout(t.timer);
          inFlight.delete(tid);
          t.resolve({ ok: false, status: 0, url: t.url, html: "", error: reason });
        }
        runObj.notifyWaiters();
      },
    };

    const fetchPage = (url, referrer, opts = {}) => {
      return new Promise((resolve) => {
        const taskId = `t-${++taskSeq}`;
        runObj.progress.count += 1;
        const item = {
          taskId,
          url,
          referrer: referrer || url,
          method: opts.method || "GET",
          headers: opts.headers || {},
          body: opts.body ?? null,
          resolve,
          timer: null,
        };
        queue.push(item);
        runObj.notifyWaiters();
      });
    };

    if (connectTimeoutMs && connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        if (!collectorConnected && !runObj.settled) {
          runObj.abortPending("collector_connect_timeout");
        }
      }, connectTimeoutMs);
    }

    const merged = { ...defaultRunOptions, ...runOptions };
    runObj.finishedPromise = runScrapePipeline({
      root,
      outRoot,
      fetchPage,
      options: merged,
      onProgress: (p) => {
        runObj.progress = { ...runObj.progress, ...p };
      },
      log,
    })
      .then((summary) => {
        runObj.settled = true;
        runObj.summary = summary;
        lastSummary = summary;
        if (connectTimer) clearTimeout(connectTimer);
        runObj.notifyWaiters();
        return summary;
      })
      .catch((err) => {
        const summary = {
          finished_at: nowJst(),
          root,
          outRoot,
          exitCode: err?.exitCode || EXIT_CODES.failed,
          error: String(err?.message || err),
          results: [],
        };
        runObj.settled = true;
        runObj.summary = summary;
        lastSummary = summary;
        if (connectTimer) clearTimeout(connectTimer);
        runObj.notifyWaiters();
        return summary;
      });

    runObj.nextForCollector = async ({ taskId, result }) => {
      runObj.markConnected();

      if (taskId && inFlight.has(taskId)) {
        const active = inFlight.get(taskId);
        clearTimeout(active.timer);
        inFlight.delete(taskId);
        active.resolve(result || { ok: false, status: 0, url: active.url, html: "", error: "empty result" });
      }

      const waitUntilReady = () => {
        if (runObj.settled || queue.length > 0) return Promise.resolve();
        return new Promise((resolve) => {
          const t = setTimeout(() => {
            const idx = waiters.indexOf(wake);
            if (idx >= 0) waiters.splice(idx, 1);
            resolve();
          }, 20000);
          const wake = () => {
            clearTimeout(t);
            resolve();
          };
          waiters.push(wake);
        });
      };

      await waitUntilReady();

      if (runObj.settled) {
        return { ok: true, action: "done", runId: runObj.id, summary: runObj.summary };
      }

      if (queue.length > 0) {
        const nextTask = queue.shift();
        nextTask.timer = setTimeout(() => {
          if (inFlight.has(nextTask.taskId)) {
            inFlight.delete(nextTask.taskId);
            nextTask.resolve({
              ok: false,
              status: 0,
              url: nextTask.url,
              html: "",
              error: "collector_task_timeout",
            });
          }
        }, 45000);
        inFlight.set(nextTask.taskId, nextTask);
        return {
          ok: true,
          action: "fetch",
          runId: runObj.id,
          progress: runObj.progress,
          task: {
            taskId: nextTask.taskId,
            url: nextTask.url,
            referrer: nextTask.referrer,
            method: nextTask.method,
            headers: nextTask.headers,
            body: nextTask.body,
          },
        };
      }

      return {
        ok: true,
        action: "wait",
        retryMs: 250,
        runId: runObj.id,
        progress: runObj.progress,
      };
    };

    currentRun = runObj;
    return { runId: id, alreadyRunning: false, run: runObj };
  }

  let actualPort = port;
  const server = http.createServer(async (req, res) => {
    if (!applyCors(req, res, actualPort)) {
      sendJson(res, 403, { ok: false, error: "forbidden_origin" });
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${actualPort}`);

    if (req.method === "GET" && reqUrl.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buildHomeHtml(actualPort, readStatusDoc()));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/collector.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(buildCollectorScript(actualPort));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/status") {
      sendJson(res, 200, {
        ok: true,
        port: actualPort,
        activeRun: Boolean(currentRun && !currentRun.settled),
        activeRunId: currentRun && !currentRun.settled ? currentRun.id : null,
        progress: currentRun?.progress || null,
        pendingTrigger: Boolean(pendingTrigger),
        pendingTriggerOptions: pendingTrigger,
        status_file: readStatusDoc(),
      });
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/trigger") {
      try {
        const body = await readJsonBody(req);
        pendingTrigger = body || {};
        sendJson(res, 200, { ok: true, pendingTrigger: true });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/runs/start") {
      try {
        const body = await readJsonBody(req);
        pendingTrigger = null;
        const started = startRun(body || {});
        sendJson(res, 200, {
          ok: true,
          runId: started.runId,
          alreadyRunning: started.alreadyRunning,
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
      return;
    }

    if (req.method === "POST" && reqUrl.pathname === "/api/collector/next") {
      try {
        const body = await readJsonBody(req);
        if (!currentRun) {
          sendJson(res, 200, { ok: true, action: "done", summary: lastSummary });
          return;
        }
        if (body.runId && body.runId !== currentRun.id) {
          sendJson(res, 409, { ok: false, error: "runId_mismatch", activeRunId: currentRun.id });
          return;
        }
        const reply = await currentRun.nextForCollector(body);
        sendJson(res, 200, reply);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: String(err.message || err) });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: "not_found" });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      actualPort = server.address().port;
      resolve();
    });
  });

  let prequeued = null;
  if (prequeuedRunOptions !== null) {
    prequeued = startRun(prequeuedRunOptions);
  }

  return {
    server,
    port: actualPort,
    collectorUrl: `http://127.0.0.1:${actualPort}/collector.js`,
    prequeuedRun: prequeued?.run || null,
    close: () =>
      new Promise((resolve) => {
        if (currentRun && !currentRun.settled) {
          currentRun.abortPending("server_closing");
        }
        server.close(() => resolve());
      }),
  };
}
