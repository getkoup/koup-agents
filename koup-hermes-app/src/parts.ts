/** An artifact page is kept as one file with up to four marked parts: the page (HTML), its design (CSS), its actions (JS) and its data (JSON).
 *  So the agent can change one part alone, and older pages, downloads and versions work like any other page. */
export type Parts = { css?: unknown; js?: unknown; data?: unknown };
type Place = { from: number; to: number; text: string };

const DATA = /(<script\b(?=[^>]*\bid=["']?data["'\s>])(?=[^>]*application\/json)[^>]*>)([\s\S]*?)(<\/script>)/i;
const inScript = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");
const jsSafe = (text: string) => text.replace(/<\/(script)/gi, "<\\/$1");
const cssSafe = (text: string) => text.replace(/<\/(style)/gi, "<\\/$1");

const blocks = (html: string, tag: "style" | "script") => [...html.matchAll(new RegExp(`(<${tag}\\b([^>]*)>)([\\s\\S]*?)</${tag}>`, "gi"))]
  .map((found) => ({ head: found[2]!, from: found.index + found[1]!.length, to: found.index + found[1]!.length + found[3]!.length, text: found[3]! }));
/** The marked part, or the only block of its kind in a page that was made in one piece. */
function find(html: string, part: "css" | "js"): Place | null {
  const found = blocks(html, part === "css" ? "style" : "script").filter(({ head }) => part === "css" || (!/\bsrc\s*=/i.test(head) && !/\btype\s*=\s*["']?(?!module|text\/javascript)/i.test(head)));
  return found.find(({ head }) => new RegExp(`\\bid=["']?koup-${part}\\b`, "i").test(head)) ?? (found.length === 1 ? found[0]! : null);
}
const put = (html: string, place: { from: number; to: number }, text: string) => html.slice(0, place.from) + text + html.slice(place.to);

function parseData(data: unknown) {
  if (typeof data === "string") try { data = JSON.parse(data); } catch { throw new Error("Nothing was changed. data must be JSON."); }
  if (!data || typeof data !== "object") throw new Error("Nothing was changed. data must be JSON.");
  return data;
}
const text = (value: unknown, name: string) => { if (typeof value !== "string") throw new Error(`Nothing was changed. ${name} must be text.`); return value; };

/** Puts the given parts in a page. A part that is already there is replaced, the others stay as they are. */
export function setParts(html: string, { css, js, data }: Parts) {
  const add: { head: string; body: string } = { head: "", body: "" };
  if (css !== undefined) { const now = find(html, "css"), next = cssSafe(text(css, "css")); if (now) html = put(html, now, next); else add.head = `<style id="koup-css">\n${next}\n</style>\n`; }
  if (data !== undefined) { if (DATA.test(html)) html = replaceData(html, data); else add.body += `<script type="application/json" id="data">${inScript(parseData(data))}</script>\n`; }
  if (js !== undefined) { const now = find(html, "js"), next = jsSafe(text(js, "js")); if (now) html = put(html, now, next); else add.body += `<script id="koup-js">\n${next}\n</script>\n`; }
  if (!add.head && !add.body) return html;
  if (!/<(html|body|head)\b/i.test(html)) return `<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n${add.head}</head>\n<body>\n${html.replace(/^\s*<!doctype[^>]*>\s*/i, "")}\n${add.body}</body>\n</html>\n`;
  if (add.head) { const at = html.search(/<\/head>|<body\b/i), start = html.match(/<html[^>]*>/i); html = put(html, at >= 0 ? { from: at, to: at } : { from: start ? start.index! + start[0].length : 0, to: start ? start.index! + start[0].length : 0 }, add.head); }
  if (add.body) { const found = html.toLowerCase().lastIndexOf("</body>"), at = found >= 0 ? found : html.length; html = put(html, { from: at, to: at }, add.body); }
  return html;
}
/** A new page keeps the design, the actions and the data of the old one, when those were kept apart and the new page does not bring its own. */
export function carryParts(old: string, html: string, given: Parts): Parts {
  const marked = (part: "css" | "js") => { const found = find(old, part); return found && blocks(old, part === "css" ? "style" : "script").some((block) => block.from === found.from && /\bid=["']?koup-/i.test(block.head)) ? found.text.trim() : undefined; };
  const own = { css: /<style\b/i.test(html), js: Boolean(html.match(/<script\b(?![^>]*(application\/json|\bsrc\s*=))/i)), data: DATA.test(html) }, data = old.match(DATA)?.[2];
  // A page with its own actions reads its own data, so the old data would only be in the way.
  return { css: given.css ?? (own.css ? undefined : marked("css")), js: given.js ?? (own.js ? undefined : marked("js")), data: given.data ?? (own.data || own.js || !marked("js") || !data ? undefined : JSON.parse(data)) };
}

/** Puts new numbers in the page's own data block and leaves the design alone. */
export function replaceData(html: string, data: unknown) {
  const value = parseData(data);
  if (!DATA.test(html)) throw new Error('Nothing was changed. This page has no <script type="application/json" id="data"> block. Use changes instead.');
  return html.replace(DATA, (_all, open: string, _old, close: string) => `${open}${inScript(value)}${close}`);
}
export function readData(html: string): unknown { const found = html.match(DATA); if (!found) return undefined; try { return JSON.parse(found[2]!); } catch { return undefined; } }
/** The page without its data. Two versions with the same rest differ only in their numbers. */
export const withoutData = (html: string) => html.replace(DATA, "$1$3");
/** What each part of a page weighs, so the agent knows what it can change alone. */
export function aboutParts(html: string) {
  const css = find(html, "css"), js = find(html, "js"), data = readData(html);
  const shape = (value: unknown): string => Array.isArray(value) ? `list of ${value.length}${value[0] && typeof value[0] === "object" ? ` with ${Object.keys(value[0]).slice(0, 12).join(", ")}` : ""}` : value && typeof value === "object" ? `{ ${Object.entries(value).slice(0, 20).map(([key, item]) => `${key}: ${shape(item)}`).join("; ")} }` : typeof value;
  return { alone: [css && "css", js && "js", data !== undefined && "data"].filter(Boolean) as string[], data: data === undefined ? "" : shape(data).slice(0, 1500) };
}

const same = (a: unknown, b: unknown) => a === b || String(a) === String(b);
/** Changes single rows or numbers in the data. Nothing is changed unless every one of them fits. */
export function changeRows(html: string, rows: unknown) {
  if (!Array.isArray(rows) || !rows.length) throw new Error("rows must be a list of changes.");
  const data = readData(html) as any;
  if (data === undefined) throw new Error('Nothing was changed. This page has no <script type="application/json" id="data"> block. Use changes instead.');
  const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  rows.forEach((row, i) => {
    const fail = (why: string) => { throw new Error(`Nothing was changed. Row change ${i + 1}: ${why}`); }, path = String(row?.in ?? "").split(".").filter(Boolean);
    let target = data;
    for (const key of path) { if (target === null || typeof target !== "object" || !Object.hasOwn(target, key)) fail(`the data has no "${row.in}". It is: ${aboutParts(html).data.slice(0, 120)}`); target = target[key]; }
    if (!Array.isArray(target)) { if (!object(target) || !object(row.set)) fail(`"${row?.in ?? ""}" is not a list, so give set with the values to change.`); for (const [key, value] of Object.entries(row.set)) Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true }); return; }
    if (row.add !== undefined) { target.push(...(Array.isArray(row.add) ? row.add : [row.add])); return; }
    if (!object(row.where) || !Object.keys(row.where).length) fail("give where, for example {\"name\": \"Ad 3\"}, to say which row.");
    const found = target.flatMap((item: any, at: number) => object(item) && Object.entries(row.where).every(([key, value]) => same(item[key], value)) ? [at] : []);
    if (!found.length) fail(`no row fits ${JSON.stringify(row.where).slice(0, 80)}.`);
    if (found.length > 1 && !row.all) fail(`${found.length} rows fit ${JSON.stringify(row.where).slice(0, 80)}. Say it more exactly, or set all to true.`);
    if (row.remove) { for (const at of found.reverse()) target.splice(at, 1); return; }
    if (!object(row.set)) fail("give set, add or remove.");
    for (const at of found) target[at] = { ...target[at], ...row.set };
  });
  return replaceData(html, data);
}
