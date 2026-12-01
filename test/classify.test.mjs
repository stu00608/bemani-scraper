import assert from "node:assert/strict";
import test from "node:test";
import { EXIT_CODES, classifyKonamiResponse, parseUserStatus } from "../src/core/classify.mjs";

function htmlWithState(state, body = "<div>OK</div>") {
  const userstatus = {
    1: { maintxt: "このコンテンツを閲覧するにはログインしてください。", path: "/gate/p/login.html" },
    2: { maintxt: "ベーシックコースへの加入が必要です。", path: "/payment/p/select_course.html?course=eaBASIC" },
    4: { maintxt: "参照中のe-amusement passがありません。", path: "/gate/eapass/menu.html" },
    5: { maintxt: "プレーデータがありません。", path: "/gate/eapass/menu.html" },
    region: "JP",
    state,
  };
  return `<!doctype html><html><body>${body}<script>ea_common_template.userstatus=${JSON.stringify(userstatus)};</script></body></html>`;
}

test("healthy page is not tricked by embedded ea_common_template.userstatus dictionary strings", () => {
  const html = htmlWithState({
    course: { eaBASIC: true },
    eapass: true,
    login: true,
    playdata: true,
  });
  const res = classifyKonamiResponse(
    { ok: true, status: 200, url: "https://p.eagate.573.jp/game/sdvx/vii/playdata/profile/index.html", html },
    { requestedUrl: "https://p.eagate.573.jp/game/sdvx/vii/playdata/profile/index.html" },
  );
  assert.equal(res.status, "ok");
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.ok(parseUserStatus(html)?.state?.login);
});

test("HTTP 503 classifies as maintenance and aborts run (never login_expired)", () => {
  const res = classifyKonamiResponse({
    ok: false,
    status: 503,
    url: "https://p.eagate.573.jp/game/2dx/34/djdata/status.html",
    html: "<html><body>503 Service Unavailable</body></html>",
  });
  assert.equal(res.status, "maintenance");
  assert.equal(res.abortRun, true);
  assert.equal(res.exitCode, EXIT_CODES.maintenance);
});

test("maintenance HTML page with HTTP 200 classifies as maintenance", () => {
  const res = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/sdvx/vii/",
    html: "<html><body><p>ただいま定期メンテナンスのためサービスを停止しております。</p></body></html>",
  });
  assert.equal(res.status, "maintenance");
  assert.equal(res.abortRun, true);
});

test("login_expired detected via userstatus, redirect URL, or password input", () => {
  const viaUrl = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/gate/p/login.html?path=/game/sdvx/vii/",
    html: "<html><body><form><input type='password'></form></body></html>",
  });
  assert.equal(viaUrl.status, "login_expired");
  assert.equal(viaUrl.abortRun, true);
  assert.equal(viaUrl.exitCode, EXIT_CODES.login_expired);

  const viaState = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/sdvx/vii/playdata/profile/index.html",
    html: htmlWithState({ login: false, eapass: false, playdata: false }),
  });
  assert.equal(viaState.status, "login_expired");
  assert.equal(viaState.exitCode, EXIT_CODES.login_expired);
});

test("no_eapass detected cleanly", () => {
  const res = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/sdvx/vii/playdata/profile/index.html",
    html: htmlWithState({ login: true, eapass: false, playdata: false }),
  });
  assert.equal(res.status, "no_eapass");
  assert.equal(res.abortRun, true);
  assert.equal(res.exitCode, EXIT_CODES.no_eapass);
});

test("subscription_required detected via eaBASIC=false or deny message", () => {
  const viaState = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/sdvx/vii/playdata/musicdata/index.html",
    html: htmlWithState({ login: true, eapass: true, course: { eaBASIC: false }, playdata: true }),
  });
  assert.equal(viaState.status, "subscription_required");
  assert.equal(viaState.skipGame, true);
  assert.equal(viaState.exitCode, EXIT_CODES.subscription_required);

  const viaBody = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/sdvx/vii/playdata/musicdata/index.html",
    html: "<html><body><p>このサービスはe-amusement ベーシックコースの加入が必要です</p></body></html>",
  });
  assert.equal(viaBody.status, "subscription_required");
});

test("no_playdata skips game cleanly with exitCode 0", () => {
  const res = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/game/popn/popn29/playdata/index.html",
    html: htmlWithState({ login: true, eapass: true, course: { eaBASIC: true }, playdata: false }),
  });
  assert.equal(res.status, "no_playdata");
  assert.equal(res.skipGame, true);
  assert.equal(res.abortRun, false);
  assert.equal(res.exitCode, 0);
});

test("CAPTCHA / 403 / 404 / version redirect states", () => {
  const captcha = classifyKonamiResponse({
    ok: true,
    status: 200,
    url: "https://p.eagate.573.jp/",
    html: '<div class="cf-turnstile"></div>',
  });
  assert.equal(captcha.status, "captcha_or_blocked");
  assert.equal(captcha.exitCode, EXIT_CODES.captcha_or_blocked);

  const notFound = classifyKonamiResponse({
    ok: false,
    status: 404,
    url: "https://p.eagate.573.jp/game/2dx/34/djdata/status.html",
    html: "Not Found",
  });
  assert.equal(notFound.status, "version_outdated");
  assert.equal(notFound.exitCode, EXIT_CODES.version_outdated);

  const redirected = classifyKonamiResponse(
    {
      ok: true,
      status: 200,
      url: "https://p.eagate.573.jp/game/2dx/35/djdata/status.html",
      html: "<html><body>OK</body></html>",
    },
    { requestedUrl: "https://p.eagate.573.jp/game/2dx/34/djdata/status.html" },
  );
  assert.equal(redirected.status, "version_outdated");
});
