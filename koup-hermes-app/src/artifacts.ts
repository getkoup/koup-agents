import { extname } from "node:path";
import { all, newId, one, run, type User } from "./db.ts";
import { readWorkspace, writeWorkspace } from "./files.ts";
import { callingChat, liveRuns, publish } from "./live.ts";

export type Artifact = { id: string; user_id: string; chat_id: string | null; title: string; kind: string; mime: string; created_at: number; updated_at: number };
export type ArtifactRef = { id: string; version: number };

/** The tool's answer carries this mark. It is how the chat knows where each artifact belongs, also after a restart. */
const MARK = /koup_artifact:([0-9a-f-]{36}):v(\d+)/g;
export const markFor = (ref: ArtifactRef) => `koup_artifact:${ref.id}:v${ref.version}`;
/** Only the newest version of each artifact counts within one answer. */
export function findArtifacts(text: string): ArtifactRef[] {
  const found = new Map<string, number>();
  for (const match of text.matchAll(MARK)) found.set(match[1]!, Math.max(Number(match[2]), found.get(match[1]!) ?? 0));
  return [...found].map(([id, version]) => ({ id, version }));
}
export const withoutMarks = (text: string) => text.replace(/^[^\S\n]*`?koup_artifact:[0-9a-f-]{36}:v\d+`?[^\S\n]*\n?/gm, "").replace(MARK, "").trim();

const KINDS = ["chart", "report", "dashboard", "page", "prototype", "diagram", "image", "other"];
const MIMES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".svg": "text/html", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const ROWS = `SELECT a.*, c.title AS chat_title, (SELECT MAX(version) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
  FROM artifacts a LEFT JOIN chats c ON c.id = a.chat_id`;
type Row = Artifact & { chat_title: string | null; versions: number };
const show = (row: Row) => ({ id: row.id, title: row.title, kind: row.kind, mime: row.mime, versions: row.versions, at: row.updated_at, chatId: row.chat_id, chatTitle: row.chat_title });
export const listArtifacts = (user: User) => all<Row>(`${ROWS} WHERE a.user_id = ? ORDER BY a.updated_at DESC`, user.id).map(show);
/** Everything a chat made, plus artifacts from elsewhere that it shows. */
export const chatArtifacts = (user: User, chatId: string, shown: string[]) => listArtifacts(user).filter((item) => item.chatId === chatId || shown.includes(item.id));
export const getArtifact = (id: string) => one<Artifact>("SELECT * FROM artifacts WHERE id = ?", id);
export const listVersions = (id: string) => all<{ version: number; at: number }>("SELECT version, created_at AS at FROM artifact_versions WHERE artifact_id = ? ORDER BY version DESC", id);
export const deleteArtifact = (id: string) => run("DELETE FROM artifacts WHERE id = ?", id);
/** What was made in this answer so far, for showing it before the answer is finished. */
export const madeSince = (chatId: string, at: number): ArtifactRef[] =>
  all<ArtifactRef>("SELECT a.id, MAX(v.version) AS version FROM artifacts a JOIN artifact_versions v ON v.artifact_id = a.id WHERE v.chat_id = ? AND v.created_at >= ? GROUP BY a.id ORDER BY MAX(v.created_at)", chatId, at);
/** The chat is first a good guess and is set for certain once the answer is saved. */
export function settleChat(user: User, chatId: string, refs: ArtifactRef[]) {
  for (const ref of refs) {
    run("UPDATE artifact_versions SET chat_id = ? WHERE artifact_id = ? AND version = ?", chatId, ref.id, ref.version);
    if (ref.version === 1) run("UPDATE artifacts SET chat_id = ? WHERE id = ? AND user_id = ?", chatId, ref.id, user.id);
  }
}

/** Puts pictures from the person's folder inside the page, so it does not depend on them later. */
function embedImages(user: User, html: string) {
  return html.replace(/(src\s*=\s*)(["'])((?:file:\/\/)?\/workspace\/[^"']+)\2/gi, (whole, before: string, quote: string, path: string) => {
    const mime = MIMES[extname(path).toLowerCase()];
    if (!mime?.startsWith("image/")) return whole;
    try { return `${before}${quote}data:${mime};base64,${readWorkspace(user, decodeURI(path.replace("file://", ""))).toString("base64")}${quote}`; } catch { return whole; }
  });
}
function content(user: User, args: any): { mime: string; body: Buffer } {
  if (typeof args.html === "string" && args.html.trim()) return { mime: "text/html", body: Buffer.from(embedImages(user, args.html)) };
  if (typeof args.file !== "string" || !args.file) throw new Error("Give either file (a path in /workspace) or html.");
  const mime = MIMES[extname(args.file).toLowerCase()];
  if (!mime) throw new Error("An artifact is an .html file or a picture (.png, .jpg, .gif, .webp, .svg). Give other files to the person by writing their path.");
  const body = readWorkspace(user, args.file);
  if (!body.length) throw new Error("That file is empty.");
  return { mime, body: mime === "text/html" ? Buffer.from(embedImages(user, body.toString("utf8"))) : body };
}

/** Hermes does not say which chat a call is from. Its "tool started" event can arrive just after the call itself. */
async function chatNow(user: User) {
  const inTool = () => [...liveRuns.values()].some((item) => item.userId === user.id && item.steps.some((step) => !step.done && /koup|artifact|tool_call/.test(step.tool)));
  for (let i = 0; i < 10 && !inTool() && [...liveRuns.values()].some((item) => item.userId === user.id); i++) await Bun.sleep(100);
  return { chatId: callingChat(user.id), sure: inTool() };
}

function addVersion(user: User, artifact: Artifact, version: number, chatId: string | null, body: Buffer) {
  run("INSERT INTO artifact_versions (artifact_id, version, body, chat_id, created_at) VALUES (?, ?, ?, ?, ?)", artifact.id, version, body, chatId, Date.now());
  publish(user.id, { type: "artifact", id: artifact.id, version, chatId });
}

export async function artifactTool(user: User, args: any): Promise<string> {
  const mine = () => { const found = getArtifact(String(args.id ?? "")); if (!found || found.user_id !== user.id) throw new Error("This person has no artifact with that id. Use action list to find it."); return found; };
  const shown = (ref: ArtifactRef, sure: boolean) => `${markFor(ref)}\nThe person now sees this as a preview card in your answer and can open it beside the chat. Do not repeat its content or write its path or id. To change it later use action edit with id ${ref.id}.`
    + (sure ? "" : ` If you are running as a schedule, put this line alone at the end of your final answer, so it reaches the right chat: ${markFor(ref)}`);
  switch (args.action) {
    case "show": {
      const title = String(args.title ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      if (!title) throw new Error("Give the artifact a short title.");
      const { mime, body } = content(user, args), { chatId, sure } = await chatNow(user), now = Date.now();
      const kind = KINDS.includes(args.kind) ? args.kind : mime === "text/html" ? "page" : "image", id = newId();
      run("INSERT INTO artifacts (id, user_id, chat_id, title, kind, mime, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, user.id, chatId, title, kind, mime, now, now);
      addVersion(user, getArtifact(id)!, 1, chatId, body);
      return shown({ id, version: 1 }, sure);
    }
    case "edit": {
      const artifact = mine(), { mime, body } = content(user, args);
      if ((mime === "text/html") !== (artifact.mime === "text/html")) throw new Error("A page stays a page and a picture stays a picture. Use action show for a new one.");
      const { chatId, sure } = await chatNow(user), version = listVersions(artifact.id)[0]!.version + 1;
      addVersion(user, artifact, version, chatId, body);
      run("UPDATE artifacts SET title = ?, mime = ?, updated_at = ? WHERE id = ?", String(args.title ?? "").trim().slice(0, 100) || artifact.title, mime, Date.now(), artifact.id);
      return shown({ id: artifact.id, version }, sure);
    }
    case "list": {
      const words = String(args.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const found = listArtifacts(user).filter((item) => words.every((word) => `${item.title} ${item.kind} ${item.chatTitle ?? ""}`.toLowerCase().includes(word)));
      return JSON.stringify({ artifacts: found.slice(0, 40).map((item) => ({ id: item.id, title: item.title, kind: item.kind, versions: item.versions, changed: new Date(item.at).toISOString(), chat: item.chatTitle })), total: found.length });
    }
    case "read": {
      const artifact = mine(), version = Number(args.version) || listVersions(artifact.id)[0]!.version, body = getBody(artifact.id, version);
      if (!body) throw new Error("There is no such version.");
      const ext = Object.keys(MIMES).find((key) => MIMES[key] === artifact.mime)!;
      const path = writeWorkspace(user, "artifacts", `${artifact.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 50).toLowerCase() || "artifact"}-${artifact.id.slice(0, 6)}${ext}`, body);
      return `Version ${version} of "${artifact.title}" is saved at ${path}. Change that file, then use action edit with id ${artifact.id} and this file.`;
    }
    default: throw new Error("action must be show, edit, list or read.");
  }
}

export const getBody = (id: string, version: number) => { const row = one<{ body: Uint8Array }>("SELECT body FROM artifact_versions WHERE artifact_id = ? AND version = ?", id, version); return row && Buffer.from(row.body); };

const NAMES = ["bg", "side", "fg", "mut", "line", "acc", "accfg"], LIGHT = ["#fff", "#f7f7f7", "#1a1a1a", "#5c5c5c", "#e6e6e6", "#1c6b49", "#fff"], DARK = ["#191919", "#131313", "#ededed", "#aaa", "#2c2c2c", "#62c296", "#101010"];
/** Gives the page the person's colours, and tells Koup how tall the page is so previews have no empty space. */
function dress(html: string, look: URLSearchParams, saved: boolean) {
  const colours = NAMES.map((name, i) => /^[0-9a-f]{3,8}$/i.test(look.get(name) ?? "") ? `#${look.get(name)}` : LIGHT[i]!);
  const block = (values: string[], scheme: string) => `:root{${NAMES.map((name, i) => `--${name}:${values[i]}`).join(";")};--soft:color-mix(in srgb,var(--acc) 13%,var(--bg));color-scheme:${scheme}}`;
  const themed = /var\(--(bg|side|fg|mut|line|acc|accfg|soft)\b/.test(html);
  const style = `<style>${saved ? `${block(LIGHT, "light")}@media(prefers-color-scheme:dark){${block(DARK, "dark")}}` : block(colours, look.get("dark") === "1" && themed ? "dark" : "light")}html{${themed ? "background:var(--bg);color:var(--fg)" : "background:#fff;color:#1a1a1a"}}</style>`;
  const tell = saved ? "" : `<script>addEventListener("load",()=>{const tell=()=>parent.postMessage({koupHeight:Math.ceil(Math.max(document.body?.getBoundingClientRect().bottom||0,document.body?.scrollHeight||0))},"*");tell();setTimeout(tell,600)})</script>`;
  const meta = /<meta[^>]+charset/i.test(html) ? "" : '<meta charset="utf-8">';
  const at = html.match(/<head[^>]*>/i) ?? html.match(/<html[^>]*>/i) ?? html.match(/^\s*<!doctype[^>]*>/i), end = at ? at.index! + at[0].length : 0;
  return `${at ? html.slice(0, end) : "<!doctype html>"}${meta}${style}${tell}${html.slice(end)}`;
}
/** The page runs in a closed box: it has its own origin, so it cannot use the person's login or read Koup. */
export function serveArtifact(artifact: Artifact, version: number, look: URLSearchParams) {
  const body = getBody(artifact.id, version), saved = look.has("download");
  if (!body) return new Response("Not found", { status: 404 });
  const page = artifact.mime === "text/html", ext = Object.keys(MIMES).find((key) => MIMES[key] === artifact.mime)!;
  return new Response(page ? dress(body.toString("utf8"), look, saved) : new Uint8Array(body), { headers: {
    "Content-Type": page ? "text/html; charset=utf-8" : artifact.mime, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads; frame-ancestors 'self'",
    ...(saved ? { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${artifact.title.replace(/[/\\:*?"<>|]/g, " ").trim() || "artifact"}${ext}`)}` } : {}),
  } });
}

export const ARTIFACT_TOOL = {
  name: "artifact",
  description: "Show the person something visual in the chat: a chart, report, dashboard, web page, prototype, diagram or picture. Use it whenever seeing is better than reading, or when they ask to see, show, draw, design or make a page. Not for short answers or plain text. "
    + "show = new one (title, kind, and html or file). edit = new version of one you made before (id, and html or file); always edit instead of making a second one. list = find older ones. read = save one to /workspace so you can change it. "
    + "A page is one self-contained HTML document that works on a phone. Use the CSS variables Koup sets: --bg --side --fg --mut --line --acc --accfg --soft, so it matches the person's colours and dark mode. Pictures with src=\"/workspace/...\" are put inside the page for you. The skill koup-artifacts has more.",
  inputSchema: { type: "object", properties: {
    action: { type: "string", enum: ["show", "edit", "list", "read"] }, title: { type: "string" }, kind: { type: "string", enum: KINDS },
    html: { type: "string", description: "The full HTML. Good for small pages." }, file: { type: "string", description: "Path in /workspace of an .html file or picture. Good for big pages." },
    id: { type: "string" }, version: { type: "number" }, search: { type: "string" },
  }, required: ["action"] },
};

export const ARTIFACT_SKILL = `---
name: koup-artifacts
description: How to make good charts, reports, dashboards, pages and prototypes with the Koup artifact tool.
version: 1.0.0
---
# Artifacts in Koup

An artifact is a page or picture the person sees as a preview in your answer and opens beside the chat.

## Making one
1. Get the real data first. Never invent numbers. If something is sample data, say so on the page.
2. Write one self-contained HTML document. Small page: pass it as \`html\`. Big page: save it in /workspace and pass \`file\`.
3. Call \`artifact\` with action \`show\`, a short clear title and a kind.
4. In your answer, say in one or two sentences what it shows. Do not repeat it.

## Changing one
- Use action \`edit\` with its id. The person keeps the old versions.
- If you no longer have the HTML, use \`read\` first. It saves the page to /workspace.
- If you do not know the id, use \`list\`.

## Look
- Use Koup's colours so it fits light and dark: \`--bg\` page, \`--side\` quiet area, \`--fg\` text, \`--mut\` quiet text, \`--line\` borders, \`--acc\` main colour, \`--accfg\` text on it, \`--soft\` light tint. They are already set; do not define them again. For a page with its own brand, set both text and background colours yourself.
- The preview is 860 pixels wide and people also open it on a phone of 360 pixels, so use flexible widths and \`<meta name="viewport" content="width=device-width, initial-scale=1">\`. Wide tables scroll inside their own box.
- Start with the most important thing. Body padding about 28px, font system-ui, 16px text, plain layout.
- No \`100vh\` heights: the preview needs the real height.

## Charts
- Draw simple charts as inline SVG or HTML bars. A chart library from cdn.jsdelivr.net also works, but needs internet.
- Comparison: sorted bars. Change over time: a line. Few parts of a whole: one stacked bar. Never two different scales in one chart.
- Give it a title that says what it shows, the dates, the units and direct labels. One main colour; use others only when they mean something.

## Limits
- The page cannot read Koup or the person's login, and its numbers stay as they were when you made it.
- localStorage does not work inside an artifact. Keep state in JavaScript variables.
`;
