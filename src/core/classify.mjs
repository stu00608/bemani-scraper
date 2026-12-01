import { stripScriptsAndStyles } from "./html.mjs";

export const EXIT_CODES = {
  ok: 0,
  no_playdata: 0,
  http_error: 1,
  failed: 1,
  suspect: 1,
  login_expired: 10,
  no_eapass: 11,
  subscription_required: 12,
  version_outdated: 13,
  profile_locked: 14,
  maintenance: 20,
  captcha_or_blocked: 21,
  network_error: 22,
};

/**
 * Parse Konami's embedded `ea_common_template.userstatus = {...};` JSON.
 * Returns null if absent or unparseable.
 */
export function parseUserStatus(html) {
  const raw = String(html || "");
  const match = raw.match(/ea_common_template\.userstatus\s*=\s*(\{[\s\S]*?\})\s*;/);
  if (!match) return null;
  try {
    return JSON.parse(match[1]);
  } catch {
    return null;
  }
}

export function hasPremiumCourse(userstatus) {
  return Boolean(userstatus?.state?.course?.eaPREMIUM);
}

/**
 * Determine whether a premium-only endpoint denied access because eaPREMIUM is inactive.
 * Checks visible HTML only (stripped of `<script>`/`<style>`) so Konami's embedded
 * `ea_common_template.userstatus.errormessage` dictionary never triggers false negatives.
 */
export function isPremiumDenied(response, check = null) {
  const userstatus = check?.userstatus ?? parseUserStatus(response?.html || "");
  if (userstatus?.state?.course && userstatus.state.course.eaPREMIUM === false) {
    return true;
  }
  const visibleHtml = stripScriptsAndStyles(String(response?.html || ""));
  return /プレミアムコースへの加入が必要です|プレミアムコースの加入が必要|select_course\.html\?course=eaPREMIUM/.test(
    visibleHtml,
  );
}

function checkVersionRedirect(requestedUrl, finalUrl) {
  if (!requestedUrl || !finalUrl) return null;
  try {
    const reqPath = new URL(requestedUrl).pathname;
    const finPath = new URL(finalUrl).pathname;
    const reqM = reqPath.match(/^\/game\/([^/]+)\/([^/]+)\//);
    if (!reqM) return null;
    if (/^\/gate\/|^\/payment\/|^\/error\//.test(finPath)) return null;
    const finM = finPath.match(/^\/game\/([^/]+)\/([^/]+)\//);
    if (finM && finM[1] === reqM[1] && finM[2] !== reqM[2]) {
      return `Redirected from ${reqM[2]} to ${finM[2]}`;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Classify an HTTP response from p.eagate.573.jp into a deterministic domain status.
 * Strips <script> tags before text regexes so Konami's embedded error-text dictionary
 * inside `ea_common_template.userstatus` never causes false positives.
 */
export function classifyKonamiResponse(response, opts = {}) {
  const {
    requestedUrl = "",
    requireBasicCourse = true,
    requirePlaydata = true,
    basicCourseDeny = "このサービスはe-amusement ベーシックコースの加入が必要です",
  } = opts;

  if (!response || response.error || !response.status) {
    return {
      status: "network_error",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.network_error,
      reason: response?.error || "Empty or failed network response",
      hint: "Check network connectivity and retry.",
      hasPremium: false,
      userstatus: null,
    };
  }

  const httpStatus = Number(response.status);
  const finalUrl = String(response.url || requestedUrl || "");
  const html = String(response.html || "");
  const visibleHtml = stripScriptsAndStyles(html);
  const userstatus = parseUserStatus(html);
  const hasPremium = hasPremiumCourse(userstatus);
  const state = userstatus?.state || null;

  if (httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return {
      status: "maintenance",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.maintenance,
      reason: `HTTP ${httpStatus} from e-amusement`,
      hint: "Konami e-amusement is likely under maintenance (common 05:00-07:00 JST). Schedule cron outside maintenance hours.",
      hasPremium,
      userstatus,
    };
  }

  if (httpStatus === 403 || httpStatus === 429) {
    return {
      status: "captcha_or_blocked",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.captcha_or_blocked,
      reason: `HTTP ${httpStatus} blocked or rate-limited`,
      hint: "Stop immediately. Wait before retrying or run `npm run login` interactively to inspect.",
      hasPremium,
      userstatus,
    };
  }

  if (
    /cf-turnstile|g-recaptcha|h-captcha|challenges\.cloudflare\.com|ただいまアクセスが集中/i.test(
      html,
    )
  ) {
    return {
      status: "captcha_or_blocked",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.captcha_or_blocked,
      reason: "CAPTCHA or anti-bot challenge detected",
      hint: "Do not bypass automatically. Run `npm run login` interactively.",
      hasPremium,
      userstatus,
    };
  }

  if (
    /ただいまメンテナンス中|定期メンテナンスのため|メンテナンスを実施しております|ただいまサービスを停止しております/.test(
      visibleHtml,
    )
  ) {
    return {
      status: "maintenance",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.maintenance,
      reason: "Maintenance notice page detected",
      hint: "Konami e-amusement is under maintenance. Retry later.",
      hasPremium,
      userstatus,
    };
  }

  if (httpStatus === 404) {
    return {
      status: "version_outdated",
      ok: false,
      abortRun: false,
      skipGame: true,
      exitCode: EXIT_CODES.version_outdated,
      reason: `HTTP 404 for ${finalUrl}`,
      hint: "Cabinet version slug or URL path may have changed. Update config/sites.json.",
      hasPremium,
      userstatus,
    };
  }

  const redirectedToLogin = /\/gate\/p\/login\.html|login\.konami\.net/i.test(finalUrl);
  const hasPasswordForm = /<input[^>]*type=["']password["']/i.test(visibleHtml);
  const visibleLoginPrompt =
    /このコンテンツを閲覧するにはログインしてください|ログインしてください|パスワードを入力/.test(
      visibleHtml,
    ) && !/ログアウト/.test(visibleHtml);

  if (state?.login === false || redirectedToLogin || hasPasswordForm || visibleLoginPrompt) {
    return {
      status: "login_expired",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.login_expired,
      reason: redirectedToLogin
        ? `Redirected to login page (${finalUrl})`
        : "Not logged in to e-amusement",
      hint: "Run `npm run login` and sign in to your KONAMI ID in Chromium.",
      hasPremium,
      userstatus,
    };
  }

  if (
    state?.eapass === false ||
    /参照中のe-amusement passがありません/.test(visibleHtml)
  ) {
    return {
      status: "no_eapass",
      ok: false,
      abortRun: true,
      skipGame: false,
      exitCode: EXIT_CODES.no_eapass,
      reason: "No active e-amusement pass selected on this KONAMI ID",
      hint: "Bind or select your active e-amusement pass on p.eagate.573.jp.",
      hasPremium,
      userstatus,
    };
  }

  const lacksBasicFlag = state?.course && state.course.eaBASIC === false;
  const visibleBasicDeny =
    visibleHtml.includes(basicCourseDeny) ||
    /ベーシックコースへの加入が必要です|ベーシックコースの加入が必要|select_course\.html\?course=eaBASIC/.test(
      visibleHtml,
    );

  if (requireBasicCourse && (lacksBasicFlag || visibleBasicDeny)) {
    return {
      status: "subscription_required",
      ok: false,
      abortRun: false,
      skipGame: true,
      exitCode: EXIT_CODES.subscription_required,
      reason: "e-amusement Basic Course subscription required",
      hint: "Subscribe to e-amusement Basic Course (¥330/mo) on your KONAMI ID to read score lists.",
      hasPremium,
      userstatus,
    };
  }

  if (
    requirePlaydata &&
    (state?.playdata === false ||
      /プレーデータがありません|プレーデータが存在しません/.test(visibleHtml))
  ) {
    return {
      status: "no_playdata",
      ok: false,
      abortRun: false,
      skipGame: true,
      exitCode: EXIT_CODES.no_playdata,
      reason: "No play data on this cabinet for the active e-amusement pass",
      hint: "Play this game at least once with your card to generate play data.",
      hasPremium,
      userstatus,
    };
  }

  const verRedirect = checkVersionRedirect(requestedUrl, finalUrl);
  if (verRedirect) {
    return {
      status: "version_outdated",
      ok: false,
      abortRun: false,
      skipGame: true,
      exitCode: EXIT_CODES.version_outdated,
      reason: verRedirect,
      hint: "Update config/sites.json to match the new cabinet version slug.",
      hasPremium,
      userstatus,
    };
  }

  if (httpStatus >= 200 && httpStatus < 300) {
    return {
      status: "ok",
      ok: true,
      abortRun: false,
      skipGame: false,
      exitCode: EXIT_CODES.ok,
      reason: "ok",
      hint: null,
      hasPremium,
      userstatus,
    };
  }

  return {
    status: "http_error",
    ok: false,
    abortRun: false,
    skipGame: false,
    exitCode: EXIT_CODES.http_error,
    reason: `Unexpected HTTP ${httpStatus} at ${finalUrl}`,
    hint: "Inspect raw snapshot or retry later.",
    hasPremium,
    userstatus,
  };
}
