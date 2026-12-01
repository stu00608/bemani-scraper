import { decodeHtml } from "./html.mjs";

/**
 * Extract CSV payload rendered inside a Konami <textarea> (such as SDVX download/index.html
 * or IIDX score_download.html). Decodes HTML entities (including `&#13;` newlines) before splitting.
 */
export function extractTextareaCsv(rawHtml, textareaId = null) {
  const html = String(rawHtml || "");
  let re;
  if (textareaId) {
    const escapedId = String(textareaId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    re = new RegExp(`<textarea[^>]*id=["']${escapedId}["'][^>]*>([\\s\\S]*?)<\\/textarea>`, "i");
  } else {
    re = /<textarea[^>]*>([\s\S]*?)<\/textarea>/i;
  }
  const match = html.match(re);
  if (!match) return null;
  const decoded = decodeHtml(match[1]).replace(/^\uFEFF/, "").trim();
  if (!decoded) return null;
  return decoded.split(/\r\n|\r|\n/).join("\n");
}

/**
 * Parse CSV text into `{ headers, rows }`, skipping blank lines.
 * Defaults to `quoted = false` because Konami `<textarea>` CSV exports do not RFC-4180 quote fields
 * (they substitute commas with `，` and emit bare `"` verbatim inside song/artist names).
 */
export function parseCsvRows(csvText, { quoted = false } = {}) {
  const text = String(csvText || "").replace(/^\uFEFF/, "");
  if (!text.trim()) return { headers: [], rows: [] };
  if (!quoted) {
    const records = text
      .split(/\r\n|\r|\n/)
      .filter((line) => line.length > 0)
      .map((line) => line.split(","));
    return records.length
      ? { headers: records[0], rows: records.slice(1) }
      : { headers: [], rows: [] };
  }

  const records = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((cell) => cell !== "")) records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((cell) => cell !== "")) records.push(row);

  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}
