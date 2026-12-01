import fs from "node:fs";
import path from "node:path";

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  eacute: "é",
  Eacute: "É",
  egrave: "è",
  ecirc: "ê",
  euml: "ë",
  aacute: "á",
  agrave: "à",
  acirc: "â",
  Atilde: "Ã",
  atilde: "ã",
  iacute: "í",
  igrave: "ì",
  icirc: "î",
  iuml: "ï",
  oacute: "ó",
  ograve: "ò",
  ocirc: "ô",
  otilde: "õ",
  ouml: "ö",
  Ouml: "Ö",
  uacute: "ú",
  ugrave: "ù",
  ucirc: "û",
  uuml: "ü",
  Uuml: "Ü",
  yacute: "ý",
  Yacute: "Ý",
  auml: "ä",
  Auml: "Ä",
  Oslash: "Ø",
  oslash: "ø",
  Aring: "Å",
  aring: "å",
  AElig: "Æ",
  aelig: "æ",
  szlig: "ß",
  ccedil: "ç",
  Ccedil: "Ç",
  ntilde: "ñ",
  Ntilde: "Ñ",
  sup1: "¹",
  sup2: "²",
  sup3: "³",
  infin: "∞",
  radic: "√",
  frac12: "½",
  heartsuit: "♥",
  hearts: "♥",
  spades: "♠",
  clubs: "♣",
  diams: "♦",
  star: "☆",
  tilde: "~",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  times: "×",
  divide: "÷",
  plusmn: "±",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  middot: "·",
  yen: "¥",
  euro: "€",
};

/** Decode named, decimal, and hexadecimal HTML entities in pure JS. */
export function decodeHtml(input) {
  if (input == null) return "";
  return String(input).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, ent) => {
    if (ent[0] === "#") {
      const code =
        ent[1] === "x" || ent[1] === "X"
          ? Number.parseInt(ent.slice(2), 16)
          : Number.parseInt(ent.slice(1), 10);
      if (Number.isInteger(code) && code >= 0 && code <= 0x10ffff) {
        return code === 0xa0 ? " " : String.fromCodePoint(code);
      }
      return full;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, ent)
      ? NAMED_ENTITIES[ent]
      : full;
  });
}

export function stripScriptsAndStyles(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");
}

export function stripTags(html) {
  return decodeHtml(stripScriptsAndStyles(html).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

export function nowJst(date = new Date()) {
  const s = date.toLocaleString("sv-SE", { timeZone: "Asia/Tokyo" });
  return s.replace(" ", "T") + "+09:00";
}

export function snapshotName(iso) {
  return iso.replace(/:/g, "-");
}

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

/** Atomically write JSON via temp file + rename so crashes never corrupt state. */
export function writeJsonAtomic(filePath, obj) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(obj, null, 2) + "\n");
  fs.renameSync(tmpPath, filePath);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randDelay(minMs = 600, maxMs = 1100) {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

/**
 * Resolve persistent chart-metadata cache root. Keeps production caches at
 * `<root>/data` while isolating temporary `--out-dir` test runs under `<outRoot>/_data`.
 */
export function resolveDataRoot(root, outRoot) {
  if (!root) return outRoot ? path.join(outRoot, "_data") : null;
  if (outRoot && path.resolve(outRoot) !== path.resolve(root, "out")) {
    return path.join(outRoot, "_data");
  }
  return path.join(root, "data");
}
