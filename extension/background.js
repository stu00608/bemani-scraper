const ALARM_DAILY = "bemani-daily";
const ALARM_POLL = "bemani-poll";

const DEFAULT_SETTINGS = {
  serverUrl: "http://127.0.0.1:7573",
  autoDaily: false,
  dailyHour: 12,
  dailyMinute: 30,
  games: ["sdvx", "iidx", "popn", "jubeat", "ddr"],
  pollTrigger: false,
};

let activePromise = null;
let lastRunState = { running: false, message: "Idle", summary: null, error: null };

async function getSettings() {
  const stored = await chrome.storage.local.get("settings");
  return { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await chrome.storage.local.set({ settings: next });
  await syncAlarms(next);
  return next;
}

function nextDailyTimestamp(hour, minute) {
  const now = new Date();
  const target = new Date(now);
  target.setHours(hour, minute, 0, 0);
  if (target.getTime() <= now.getTime() + 10000) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

async function syncAlarms(settings) {
  await chrome.alarms.clear(ALARM_DAILY);
  if (settings.autoDaily) {
    chrome.alarms.create(ALARM_DAILY, {
      when: nextDailyTimestamp(Number(settings.dailyHour), Number(settings.dailyMinute)),
      periodInMinutes: 24 * 60,
    });
  }
  await chrome.alarms.clear(ALARM_POLL);
  if (settings.pollTrigger) {
    chrome.alarms.create(ALARM_POLL, { periodInMinutes: 1 });
  }
}

function waitForTabComplete(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve();
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === "complete") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
}

async function ensureKonamiTab() {
  const tabs = await chrome.tabs.query({ url: "https://p.eagate.573.jp/*" });
  const readyTab = tabs.find((t) => (t.url || "").startsWith("https://p.eagate.573.jp/"));
  if (readyTab?.id != null) {
    return { tabId: readyTab.id, created: false };
  }
  const tab = await chrome.tabs.create({
    url: "https://p.eagate.573.jp/",
    active: false,
  });
  await waitForTabComplete(tab.id);
  return { tabId: tab.id, created: true };
}

async function inPageFetch(task) {
  try {
    const init = {
      credentials: "include",
      cache: "no-store",
      method: task.method || "GET",
      referrer: task.referrer || location.href,
      headers: task.headers || {},
    };
    if (task.body != null) init.body = task.body;
    const res = await fetch(task.url, init);
    return {
      ok: res.ok,
      status: res.status,
      url: res.url,
      html: await res.text(),
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      url: task.url,
      html: "",
      error: String(err && err.message ? err.message : err),
    };
  }
}

async function runCollection(overrideOptions = {}) {
  if (activePromise) return activePromise;

  activePromise = (async () => {
    const settings = await getSettings();
    const baseUrl = settings.serverUrl.replace(/\/$/, "");
    let tabInfo = null;

    lastRunState = { running: true, message: "Starting bridge run...", summary: null, error: null };

    try {
      const startPayload = {
        only: overrideOptions.only || settings.games,
        skipMeta: Boolean(overrideOptions.skipMeta),
      };
      const startRes = await fetch(`${baseUrl}/api/runs/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(startPayload),
      });
      const startData = await startRes.json();
      if (!startData.ok) throw new Error(startData.error || "Failed to start run");

      const runId = startData.runId;
      tabInfo = await ensureKonamiTab();

      let nextBody = { runId };
      let count = 0;

      while (true) {
        const nextRes = await fetch(`${baseUrl}/api/collector/next`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nextBody),
        });
        const cmd = await nextRes.json();
        if (!cmd.ok) throw new Error(cmd.error || "Bridge error");

        if (cmd.action === "wait") {
          await new Promise((r) => setTimeout(r, cmd.retryMs || 250));
          nextBody = { runId };
          continue;
        }
        if (cmd.action === "done") {
          lastRunState = {
            running: false,
            message:
              cmd.summary?.exitCode === 0
                ? "Completed"
                : `Stopped (${cmd.summary?.auth?.status || "exit " + cmd.summary?.exitCode})`,
            summary: cmd.summary,
            error: null,
          };
          return lastRunState;
        }
        if (cmd.action === "fetch") {
          count++;
          lastRunState.message = `Fetching ${cmd.progress?.game || "preflight"} (#${count})...`;
          const execResults = await chrome.scripting.executeScript({
            target: { tabId: tabInfo.tabId },
            world: "MAIN",
            func: inPageFetch,
            args: [cmd.task],
          });
          const result = execResults?.[0]?.result || {
            ok: false,
            status: 0,
            url: cmd.task.url,
            html: "",
            error: "executeScript returned empty result",
          };
          nextBody = { runId, taskId: cmd.task.taskId, result };
        }
      }
    } catch (err) {
      lastRunState = {
        running: false,
        message: "Error",
        summary: null,
        error: String(err?.message || err),
      };
      return lastRunState;
    } finally {
      if (tabInfo?.created && tabInfo?.tabId != null) {
        chrome.tabs.remove(tabInfo.tabId).catch(() => {});
      }
      activePromise = null;
    }
  })();

  return activePromise;
}

chrome.runtime.onInstalled.addListener(async () => {
  const settings = await getSettings();
  await syncAlarms(settings);
});

chrome.runtime.onStartup.addListener(async () => {
  const settings = await getSettings();
  await syncAlarms(settings);
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_DAILY) {
    await runCollection();
    return;
  }
  if (alarm.name === ALARM_POLL) {
    const settings = await getSettings();
    try {
      const res = await fetch(`${settings.serverUrl.replace(/\/$/, "")}/api/status`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.pendingTrigger && !data.activeRun) {
        await runCollection(data.pendingTriggerOptions || {});
      }
    } catch {
      /* local bridge not running */
    }
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "GET_STATE") {
    getSettings().then(async (settings) => {
      let serverStatus = null;
      try {
        const r = await fetch(`${settings.serverUrl.replace(/\/$/, "")}/api/status`);
        if (r.ok) serverStatus = await r.json();
      } catch {
        serverStatus = null;
      }
      sendResponse({ settings, runState: lastRunState, serverStatus });
    });
    return true;
  }
  if (msg?.type === "SAVE_SETTINGS") {
    saveSettings(msg.settings || {}).then((settings) => sendResponse({ ok: true, settings }));
    return true;
  }
  if (msg?.type === "START_SCRAPE") {
    runCollection(msg.options || {}).then((res) => sendResponse(res));
    return true;
  }
  return false;
});
