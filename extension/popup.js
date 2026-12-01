const serverUrlInput = document.getElementById("serverUrl");
const autoDailyInput = document.getElementById("autoDaily");
const dailyTimeInput = document.getElementById("dailyTime");
const scrapeBtn = document.getElementById("scrapeBtn");
const loginBtn = document.getElementById("loginBtn");
const statusBox = document.getElementById("statusBox");
const gameBoxes = [...document.querySelectorAll("#games input[type=checkbox]")];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function collectSettingsFromUi() {
  const [hh, mm] = (dailyTimeInput.value || "12:30").split(":").map(Number);
  return {
    serverUrl: serverUrlInput.value.trim() || "http://127.0.0.1:7573",
    autoDaily: autoDailyInput.checked,
    dailyHour: Number.isFinite(hh) ? hh : 12,
    dailyMinute: Number.isFinite(mm) ? mm : 30,
    games: gameBoxes.filter((b) => b.checked).map((b) => b.value),
  };
}

function renderState(res) {
  if (!res) return;
  const s = res.settings;
  serverUrlInput.value = s.serverUrl;
  autoDailyInput.checked = Boolean(s.autoDaily);
  dailyTimeInput.value = `${pad2(s.dailyHour)}:${pad2(s.dailyMinute)}`;
  const selected = new Set(s.games || []);
  for (const b of gameBoxes) b.checked = selected.has(b.value);

  const lines = [];
  if (!res.serverStatus) {
    lines.push("Bridge: NOT RUNNING (run `npm run serve`)");
  } else {
    lines.push(`Bridge: OK (port ${res.serverStatus.port})`);
    const auth = res.serverStatus.status_file?.auth;
    if (auth) lines.push(`Auth: ${auth.status} (${auth.checked_at || ""})`);
    const games = res.serverStatus.status_file?.games || {};
    for (const [g, info] of Object.entries(games)) {
      lines.push(`${g}: ${info.last_status} (${info.charts_with_score ?? "-"})`);
    }
  }
  if (res.runState?.running) lines.push(`Run: ${res.runState.message}`);
  else if (res.runState?.error) lines.push(`Error: ${res.runState.error}`);
  statusBox.textContent = lines.join("\n");
}

async function refresh() {
  const res = await chrome.runtime.sendMessage({ type: "GET_STATE" });
  renderState(res);
}

async function persist() {
  await chrome.runtime.sendMessage({
    type: "SAVE_SETTINGS",
    settings: collectSettingsFromUi(),
  });
}

serverUrlInput.addEventListener("change", persist);
autoDailyInput.addEventListener("change", persist);
dailyTimeInput.addEventListener("change", persist);
for (const b of gameBoxes) b.addEventListener("change", persist);

scrapeBtn.addEventListener("click", async () => {
  await persist();
  scrapeBtn.disabled = true;
  statusBox.textContent = "Starting scrape...";
  const res = await chrome.runtime.sendMessage({
    type: "START_SCRAPE",
    options: { only: collectSettingsFromUi().games },
  });
  scrapeBtn.disabled = false;
  if (res?.error) statusBox.textContent = `Error: ${res.error}`;
  else await refresh();
});

loginBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: "https://p.eagate.573.jp/gate/p/login.html" });
});

refresh();
setInterval(refresh, 2500);
