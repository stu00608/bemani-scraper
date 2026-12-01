/**
 * Example post-scrape hook.
 * Run via:
 *   node src/cli.mjs scrape --hook examples/post-scrape-hook.example.mjs
 * Or set environment variable:
 *   BEMANI_POST_HOOK=examples/post-scrape-hook.example.mjs npm run scrape
 */
export default async function onScrapeComplete(summary) {
  console.error(
    JSON.stringify({
      hook: "example",
      finished_at: summary.finished_at,
      outRoot: summary.outRoot,
      okGames: summary.results.filter((r) => r.status === "ok").map((r) => r.game),
    }),
  );
  return { ok: true };
}
