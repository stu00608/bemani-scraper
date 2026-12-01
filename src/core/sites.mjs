import path from "node:path";
import { readJson } from "./html.mjs";

export function loadSites(root) {
  const override = process.env.BEMANI_SITES_PATH;
  return readJson(override || path.join(root, "config", "sites.json"));
}

export function gameSite(root, key) {
  const sites = loadSites(root);
  const game = sites.games?.[key];
  if (!game) throw new Error(`config/sites.json missing games.${key}`);
  return { sites, game };
}

export function absUrl(sites, game, rel = "", vars = {}) {
  const host = sites.host.replace(/\/$/, "");
  const base = game.playdata_base.startsWith("http")
    ? game.playdata_base
    : host + game.playdata_base;
  let part = String(rel).replace(/^\//, "");
  for (const [k, v] of Object.entries(vars)) {
    part = part.replaceAll(`{${k}}`, encodeURIComponent(String(v)));
  }
  return new URL(part, base.replace(/\/?$/, "/")).href;
}

export function hubUrl(sites, game) {
  const host = sites.host.replace(/\/$/, "");
  const hub = game.hub.startsWith("http") ? game.hub : host + game.hub;
  return hub.replace(/\/?$/, "/");
}
