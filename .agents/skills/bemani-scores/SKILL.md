---
name: bemani-scores
description: Read, verify, and analyze local BEMANI arcade score snapshots (SDVX, beatmania IIDX, pop'n music, jubeat, DDR) scraped by bemani-scraper. Use whenever the user asks about their scores, Volforce, lamps, Jubility, Flare Skill, progress history, or scraper health.
---

# BEMANI Scores Reader

Read local JSON files under `out/` directly. Do not invent numbers or skip the status check.

## 1. Check health before trusting scores

Read `out/status.json` first.

1. Inspect `auth.status` and `auth.has_premium`:
   - `auth.has_premium`: `true` when e-amusement Premium Course (`eaPREMIUM`) is active (automatically enables fast CSV mode for `iidx` and `sdvx`; Basic-only accounts fall back to HTML scraping automatically).
   - `ok`: session is active.
   - `login_expired` (exit `10`): tell the user to open `https://p.eagate.573.jp/gate/p/login.html` in their browser and sign in again.
   - `no_eapass` (exit `11`): tell the user to bind or select an active e-amusement pass on `p.eagate.573.jp`.
   - `maintenance` (exit `20`): Konami maintenance (often 05:00 to 07:00 JST). Wait and retry later.
   - `captcha_or_blocked` (exit `21`): stop scraping; ask the user to inspect manually in their browser.
2. Inspect `games.<game>.last_status` before reading `<game>`:
   - `ok`: `out/<game>/latest.scores.json` is current.
   - `no_playdata`: normal when the user has not played that cabinet on their active pass.
   - `subscription_required` (exit `12`): e-amusement Basic Course is required for that score list.
   - `version_outdated` (exit `13`): Konami changed a cabinet URL slug; update `config/sites.json`.
   - `suspect`: parser saw >20% fewer charts than the previous snapshot; do not overwrite conclusions using that run.

When `last_status` is not `ok`, report `games.<game>.message` and `last_success_at` instead of treating stale data as fresh.

## 2. File layout and schemas

- `out/status.json`: global auth check and per-game `last_run_at`, `last_status`, `last_success_at`, `last_snapshot`.
- `out/<game>/latest.json`: latest successful run summary (`snapshot`, `captured_at`, `player_id`, `charts_parsed`, `charts_with_score`, `profile_summary`).
- `out/<game>/latest.scores.json`: full latest dataset (`{ game, player_id, captured_at, parser_version, profile, charts }`).
- `out/<game>/snapshots/<timestamp>/`: immutable historical snapshots (`raw/`, `scores.json`, `run.json`) for diffing progress over time.

Common fields on each item in `charts`: `title`, `difficulty`, `level` (nullable), `score` (nullable), `lamp`, `ex_score` (nullable).

### Cabinet specifics

| Game | Profile fields | Chart fields and notes |
| :--- | :--- | :--- |
| `sdvx` | `player_id`, `player_name`, `volforce`, `play_count`, `skill_level` | `difficulty`: `NOV`, `ADV`, `EXH`, `MXM`, `ULT`, `INF`/`GRV`/`HVN`/`VVD`/`XCD`/`NBL`. `lamp`: `PUC`, `UC`, `MXV COMP`, `EX COMP`, `COMP`, `CRASH`, `NO PLAY`. With `eaPREMIUM`, enriched in 1 POST from official CSV (`level`, `ex_score`, `grade`, `play_count`, `clear_count`, `uc_count`, `puc_count`), skipping per-song `data_detail` requests; Basic accounts use incremental `data/sdvx/chart-meta.json`. |
| `iidx` | `dj_name`, `iidx_id`, `play_count`, `area`, `dan_rank`, `dan_rank_dp`, `danRank` | `style`: `SP` or `DP`. `difficulty`: `BEGINNER`, `NORMAL`, `HYPER`, `ANOTHER`, `LEGGENDARIA`. `score` equals EX score (`pgreat * 2 + great`). With `eaPREMIUM` (`source_mode: "premium_csv"`), `score_download.html` CSV also provides `level` (1..12), `miss_count`, `version`, `genre`, `artist`, `play_count`, `last_played_at`. `score = 0` with non-`NO PLAY` lamp indicates an inherited clear lamp from a prior version. When available, `scores.bingo` stores `{ master_name, cards }` with Rival Bingo card tasks and line counts. |
| `popn` | `player_name`, `player_id`, `popn_class`, `play_count` | `genre`, `artist`, `level` (enriched via `data/popn/chart-meta.json`), `difficulty`: `BATTLE`, `LIGHT`, `NORMAL`, `HYPER`, `EX`. `lamp` stores medal asset name (`meda_a` .. `meda_k`), `rank` stores grade asset name (`rank_s`, `rank_a3`, etc.). |
| `jubeat` | `player_name`, `player_id`, `jubility` | `difficulty`: `BSC`, `ADV`, `EXT`. `level` and `music_rate` enriched via `data/jubeat/chart-meta.json`. `lamp`: `EXCELLENT`, `FULL COMBO`, `CLEAR` (`score >= 700000`), `FAILED` (`score < 700000`), `NO PLAY`. |
| `ddr` | `player_name`, `player_id`, `play_count`, `flare_skill`, `flare_skill_dp`, `dan_rank`, `dan_rank_dp`, `danRank` | `style`: `SP` or `DP`. `difficulty`: `BEGINNER`, `BASIC`, `DIFFICULT`, `EXPERT`, `CHALLENGE`. `lamp`, `clear_kind`, `rank`, `flare_skill`, `flare_rank`, plus `scores.flare_targets.{sp,dp}.{classic,white,gold}`. Incremental `data/ddr/chart-meta.json` (`music_detail.html`) adds `level` (1..19), `artist`, `max_combo`, `play_count`, `clear_count`, `last_played_at`. |

## 3. Useful query commands

Run quick deterministic checks with Node instead of loading huge JSON arrays into context:

```bash
# 1. Overview across all games
node -e 'const fs=require("fs"); console.log(JSON.parse(fs.readFileSync("out/status.json","utf8")))'

# 2. SDVX: count lamps on Level 18 charts
node -e '
const d=JSON.parse(require("fs").readFileSync("out/sdvx/latest.scores.json","utf8"));
const lv18=d.charts.filter(c=>c.level>=18 && c.level<19);
const counts=lv18.reduce((a,c)=>(a[c.lamp]=(a[c.lamp]||0)+1,a),{});
console.log({profile:d.profile, total_lv18:lv18.length, counts});
'

# 3. Compare two snapshots for newly cleared or improved scores
node -e '
const fs=require("fs");
const load=p=>new Map(JSON.parse(fs.readFileSync(p,"utf8")).charts.map(c=>[`${c.title}|${c.difficulty}`,c]));
const prev=load("out/sdvx/snapshots/<OLD>/scores.json");
const curr=load("out/sdvx/latest.scores.json");
for (const [k,c] of curr) {
  const p=prev.get(k);
  if (c.score && (!p || c.score > (p.score||0) || c.lamp !== p.lamp)) {
    console.log(c.title, c.difficulty, p?.score, "->", c.score, p?.lamp, "->", c.lamp);
  }
}
'
```

## 4. Refreshing data on request

- Check bridge and latest status: `npm run status`
- Start local bridge server (used by Chrome Extension or Bookmarklet): `npm run serve`
- Trigger a one-shot CLI wait for browser collector: `node src/cli.mjs collect --only iidx`
- Refresh expired login: instruct the user to sign in inside their regular browser at `https://p.eagate.573.jp/gate/p/login.html`, then click **Scrape Selected Now** in the Chrome Extension (or click the Bookmarklet). Never ask for or store passwords.
