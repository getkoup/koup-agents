import { extname } from "node:path";
import { artifactLevel, artifactPerson, botsFor, getBot } from "./bots.ts";
import { all, newId, one, run, type User } from "./db.ts";
import { readWorkspace, writeWorkspace } from "./files.ts";
import { HermesError } from "./hermes.ts";
import { callingChat, liveRuns } from "./live.ts";
import { pageHelper } from "./page-helper.ts";
import { aboutParts, carryParts, changeRows, readData, setParts, withoutData } from "./parts.ts";
import { photograph, type Size } from "./photo.ts";
import { aboutChanges, attached, itemsOf, sharedPeople, tellArtifact } from "./shares.ts";

export type Artifact = { id: string; user_id: string; chat_id: string | null; title: string; kind: string; mime: string; created_at: number; updated_at: number; person_id: string | null };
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
/** What an edit can change without sending the whole page again. */
const PIECES = ["changes", "rows", "data", "css", "js"];
const MIMES: Record<string, string> = { ".html": "text/html", ".htm": "text/html", ".svg": "text/html", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

const ROWS = `SELECT a.*, c.title AS chat_title, (SELECT MAX(version) FROM artifact_versions v WHERE v.artifact_id = a.id) AS versions
  FROM artifacts a LEFT JOIN chats c ON c.id = a.chat_id`;
type Row = Artifact & { chat_title: string | null; versions: number };
const show = (row: Row) => ({ id: row.id, title: row.title, kind: row.kind, mime: row.mime, versions: row.versions, at: row.updated_at, chatId: row.chat_id, chatTitle: row.chat_title });
export const listArtifacts = (user: User) => all<Row>(`${ROWS} WHERE a.user_id = ? ORDER BY a.updated_at DESC`, user.id).map(show);
/** What a person sees under Artifacts: their own, and what the bots they can use made for everyone or for them. */
export const listBotArtifacts = (user: User, bot: User) => all<Row>(`${ROWS} WHERE a.user_id = ? ORDER BY a.updated_at DESC`, bot.id).filter((row) => [null, user.id].includes(artifactPerson(row)) && artifactLevel(user, row)).map((row) => ({ ...show(row), bot: bot.name }));
/** What others shared with this person. */
export const listShared = (user: User) => all<Row & { can_edit: number; maker: string }>(`${ROWS.replace("SELECT a.*", "SELECT a.*, p.can_edit, u.name AS maker")} JOIN artifact_people p ON p.artifact_id = a.id JOIN users u ON u.id = a.user_id WHERE p.user_id = ?`, user.id)
  .map((row) => ({ ...show(row), chatId: null, chatTitle: null, from: row.maker, canEdit: Boolean(row.can_edit) }));
export const listAllArtifacts = (user: User) => {
  const rows = [...listArtifacts(user), ...botsFor(user).flatMap((bot) => listBotArtifacts(user, bot))], has = new Set(rows.map((row) => row.id));
  return [...rows, ...listShared(user).filter((row) => !has.has(row.id))].sort((a, b) => b.at - a.at);
};
/** Everything a chat made, plus artifacts from elsewhere that it shows. */
export const chatArtifacts = (user: User, chatId: string, shown: string[]) => { const here = [...shown, ...attached(chatId)]; return (getBot(user.id) ? listArtifacts(user) : listAllArtifacts(user)).filter((item) => item.chatId === chatId || here.includes(item.id)); };
export const getArtifact = (id: string) => one<Artifact>("SELECT * FROM artifacts WHERE id = ?", id);
export const listVersions = (id: string) => all<{ version: number; at: number; by: string | null }>("SELECT version, v.created_at AS at, COALESCE(u.name, v.asked) AS by FROM artifact_versions v LEFT JOIN users u ON u.id = v.by_id WHERE artifact_id = ? ORDER BY version DESC", id);
const readUpTo = (user: User, id: string, version: number) => run("INSERT INTO artifact_read (artifact_id, user_id, version) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET version = MAX(version, excluded.version)", id, user.id, version);
/** Stops an agent from replacing a part that someone else changed after it looked last. */
function assertFresh(user: User, artifact: Artifact, args: any) {
  if (!["html", "file", "data", "css", "js"].some((name) => args[name] !== undefined)) return;
  const newest = one<{ version: number; by_id: string | null; name: string | null }>("SELECT version, by_id, COALESCE(u.name, v.asked) AS name FROM artifact_versions v LEFT JOIN users u ON u.id = v.by_id WHERE artifact_id = ? ORDER BY version DESC LIMIT 1", artifact.id)!;
  if (newest.by_id === null || newest.by_id === user.id || (one<{ version: number }>("SELECT version FROM artifact_read WHERE artifact_id = ? AND user_id = ?", artifact.id, user.id)?.version ?? 0) >= newest.version) return;
  throw new Error(`Nothing was changed. ${newest.name ?? "Someone else"} changed this artifact meanwhile. Use action read first, then make your change in the newest version.`);
}
export const renameArtifact = (id: string, title: string, person: string) => { run("UPDATE artifacts SET title = ? WHERE id = ?", title, id); run("INSERT INTO artifact_names (artifact_id, at, person, title) VALUES (?, ?, ?, ?)", id, Date.now(), person, title); };
/** What an edit did, in the agent's few words or else by the part that changed. */
const whatChanged = (args: any) => String(args.what ?? "").replace(/\s+/g, " ").trim().slice(0, 120) || (args.rows !== undefined || args.data !== undefined ? "Changed the numbers" : args.html !== undefined || args.file !== undefined ? "Changed the page" : args.css !== undefined ? "Changed the design" : args.js !== undefined ? "Changed how it works" : "Changed a few words");
export const deleteArtifact = (id: string) => { run("DELETE FROM artifacts WHERE id = ?", id); run("DELETE FROM pins WHERE item_id = ?", id); };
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
/** Makes a few exact replacements. Nothing is changed unless every one of them fits. */
export function applyChanges(html: string, changes: unknown) {
  if (!Array.isArray(changes) || !changes.length) throw new Error("changes must be a list of { find, replace }.");
  changes.forEach((change, i) => {
    const { find, replace, all: every } = change ?? {}, name = `Change ${i + 1}`;
    if (typeof find !== "string" || !find || typeof replace !== "string") throw new Error(`Nothing was changed. ${name} needs find and replace.`);
    const parts = html.split(find);
    if (parts.length === 1) throw new Error(`Nothing was changed. ${name} was not found exactly: "${find.slice(0, 80)}". Use action read, look at the page as it is now, and try again.`);
    if (parts.length > 2 && !every) throw new Error(`Nothing was changed. ${name} fits ${parts.length - 1} places: "${find.slice(0, 80)}". Give more of the text around it, or set all to true.`);
    html = parts.join(replace);
  });
  return html;
}
function edited(user: User, artifact: Artifact, args: any): { mime: string; body: Buffer } {
  const whole = args.html !== undefined || args.file !== undefined;
  if (!whole && PIECES.every((name) => args[name] === undefined)) throw new Error("Nothing to change. Give changes, rows, data, css, js, html or file.");
  if (artifact.mime !== "text/html") { if (!whole) throw new Error("Small changes only work on a page. Give a new file for a picture."); return content(user, args); }
  const now = getBody(artifact.id, listVersions(artifact.id)[0]!.version)!.toString("utf8");
  let html = now, { css, js, data } = args;
  if (whole) {
    const next = content(user, { html: args.html, file: args.file });
    if (next.mime !== "text/html") return next;
    html = next.body.toString("utf8");
    ({ css, js, data } = carryParts(now, html, { css, js, data }));
  }
  if (args.changes !== undefined) html = applyChanges(html, args.changes);
  html = setParts(html, { css, js, data });
  if (args.rows !== undefined) html = changeRows(html, args.rows);
  return { mime: artifact.mime, body: Buffer.from(embedImages(user, html)) };
}
function content(user: User, args: any): { mime: string; body: Buffer } {
  const page = (html: string) => Buffer.from(embedImages(user, setParts(html, args)));
  if (typeof args.html === "string" && args.html.trim()) return { mime: "text/html", body: page(args.html) };
  if (typeof args.file !== "string" || !args.file) throw new Error("Give either file (a path in /workspace) or html.");
  const mime = MIMES[extname(args.file).toLowerCase()];
  if (!mime) throw new Error("An artifact is an .html file or a picture (.png, .jpg, .gif, .webp, .svg). Give other files to the person by writing their path.");
  const body = readWorkspace(user, args.file);
  if (!body.length) throw new Error("That file is empty.");
  return { mime, body: mime === "text/html" ? page(body.toString("utf8")) : body };
}

function addVersion(user: User, artifact: Artifact, version: number, chatId: string | null, body: Buffer, what: string | null = null) {
  run("INSERT INTO artifact_versions (artifact_id, version, body, chat_id, created_at, by_id, what, asked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", artifact.id, version, body, chatId, Date.now(), user.id, what, (chatId && liveRuns.get(chatId)?.input?.from) || null);
  readUpTo(user, artifact.id, version);
  tellArtifact(artifact, { type: "artifact", version }, user, chatId);
}

export async function artifactTool(user: User, args: any): Promise<string> {
  const mine = (edit = false) => {
    const found = getArtifact(String(args.id ?? "")), level = found && artifactLevel(user, found);
    if (!found || !level) throw new Error("This person has no artifact with that id. Use action list to find it.");
    if (edit && level !== "edit") throw new Error("This artifact is shared with this person to read only, so it was not changed. You can read it and talk about it, or make them a separate one.");
    return found;
  };
  const shown = (ref: ArtifactRef, sure: boolean) => `${markFor(ref)}\nThe person now sees this as a preview card in your answer and can open it beside the chat. Do not repeat its content or write its path or id. To change it later use action edit with id ${ref.id}.`
    + (sure ? "" : ` If you are running as a schedule, put this line alone at the end of your final answer, so it reaches the right chat: ${markFor(ref)}`);
  switch (args.action) {
    case "show": {
      const title = String(args.title ?? "").replace(/\s+/g, " ").trim().slice(0, 100);
      if (!title) throw new Error("Give the artifact a short title.");
      const { mime, body } = content(user, args), { chatId } = await callingChat(user, "artifact", args), sure = chatId !== null, now = Date.now();
      const kind = KINDS.includes(args.kind) ? args.kind : mime === "text/html" ? "page" : "image", id = newId();
      run("INSERT INTO artifacts (id, user_id, chat_id, title, kind, mime, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, user.id, chatId, title, kind, mime, now, now);
      addVersion(user, getArtifact(id)!, 1, chatId, body);
      return shown({ id, version: 1 }, sure);
    }
    case "edit": {
      mine(true);
      // From here on nothing waits, so two edits at the same moment cannot overwrite each other.
      const { chatId } = await callingChat(user, "artifact", args), sure = chatId !== null, artifact = mine(true);
      assertFresh(user, artifact, args);
      const { mime, body } = edited(user, artifact, args);
      if ((mime === "text/html") !== (artifact.mime === "text/html")) throw new Error("A page stays a page and a picture stays a picture. Use action show for a new one.");
      const version = listVersions(artifact.id)[0]!.version + 1;
      addVersion(user, artifact, version, chatId, body, whatChanged(args));
      run("UPDATE artifacts SET title = ?, mime = ?, updated_at = ? WHERE id = ?", String(args.title ?? "").trim().slice(0, 100) || artifact.title, mime, Date.now(), artifact.id);
      return shown({ id: artifact.id, version }, sure);
    }
    case "list": {
      const words = String(args.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
      const shared = new Map(listShared(user).map((item) => [item.id, item])), rows = getBot(user.id) ? listArtifacts(user) : listAllArtifacts(user);
      const found = rows.filter((item) => words.every((word) => `${item.title} ${item.kind} ${item.chatTitle ?? ""}`.toLowerCase().includes(word)));
      return JSON.stringify({ artifacts: found.slice(0, 40).map((item) => ({ id: item.id, title: item.title, kind: item.kind, versions: item.versions, changed: new Date(item.at).toISOString(), chat: item.chatTitle, ...(shared.has(item.id) ? { shared_by: shared.get(item.id)!.from } : {}), can_edit: artifactLevel(user, getArtifact(item.id)!) === "edit" })), total: found.length });
    }
    case "read": {
      const artifact = mine(), version = Number(args.version) || listVersions(artifact.id)[0]!.version, body = getBody(artifact.id, version);
      if (!body) throw new Error("There is no such version.");
      const ext = Object.keys(MIMES).find((key) => MIMES[key] === artifact.mime)!;
      readUpTo(user, artifact.id, version);
      const may = artifactLevel(user, artifact) === "edit";
      const path = writeWorkspace(user, "artifacts", `${artifact.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 50).toLowerCase() || "artifact"}-${artifact.id.slice(0, 6)}${ext}`, body);
      return `Version ${version} of "${artifact.title}" is saved at ${path}. ${may ? `For a small change use action edit with id ${artifact.id} and changes.${alone(artifact, body)} For a big one change that file and give it to edit.` : "It is shared with this person to read only, so you cannot edit it."}${aboutPerson(user, artifact)}${aboutChanges(artifact.id)}`;
    }
    case "look": {
      const artifact = mine(), version = Number(args.version) || listVersions(artifact.id)[0]!.version, body = getBody(artifact.id, version);
      if (!body) throw new Error("There is no such version.");
      if (artifact.mime !== "text/html") throw new Error("This is a picture already. Use action read and look at the file.");
      const sizes: Size[] = args.size === "phone" || args.size === "computer" ? [args.size] : ["computer", "phone"];
      const colours = new URLSearchParams(user.dark ? [...NAMES.map((name, i) => [name, DARK[i]!.slice(1)]), ["dark", "1"]] : []);
      const { photos, problems } = await photograph(dress(body.toString("utf8"), colours, false, getSaved(artifact.id), itemsOf(artifact.id)), sizes);
      const lines = photos.map(({ size, picture, cut }) => `${size}: ${writeWorkspace(user, PHOTOS, `${artifact.id.slice(0, 6)}-v${version}-${size}-${Date.now()}.png`, picture)}${cut ? " (only the top part of this long page)" : ""}`);
      return `Pictures of version ${version} as the person sees it now:\n${lines.join("\n")}\nLook at them with your vision tool. They are only for you and are deleted after 24 hours, so do not give their paths to the person.\n${problems.length ? `Problems the browser found:\n- ${problems.join("\n- ")}` : "The browser found no errors."}`;
    }
    default: throw new Error("action must be show, edit, list, read or look.");
  }
}

function alone(artifact: Artifact, body: Buffer) {
  if (artifact.mime !== "text/html") return "";
  const { alone, data } = aboutParts(body.toString("utf8"));
  return `${alone.length ? ` These parts can be replaced alone: ${alone.join(", ")}.` : ""}${data ? ` With rows you can change single numbers in its data, which is ${data}.` : ""}`;
}

/** Where pictures of artifacts wait for the agent, inside the person's own files. */
export const PHOTOS = "temp/artifact-pictures";

type Saved = { saved: Record<string, unknown>; was: Record<string, unknown> };
type SavedRow = { artifact_id: string; saved: string; was: string; told_agent: number; updated_at: number };
const savedRow = (id: string) => one<SavedRow>("SELECT * FROM artifact_saved WHERE artifact_id = ?", id);
export const getSaved = (id: string): Saved => { const row = savedRow(id); return row ? { saved: JSON.parse(row.saved), was: JSON.parse(row.was) } : { saved: {}, was: {} }; };
export const setSaved = (id: string, { saved, was }: Saved) => {
  run("DELETE FROM artifact_pictures WHERE artifact_id = ?", id);
  run("INSERT INTO artifact_saved (artifact_id, saved, was, told_agent, updated_at) VALUES (?, ?, ?, 0, ?) ON CONFLICT DO UPDATE SET saved = excluded.saved, was = excluded.was, told_agent = 0, updated_at = excluded.updated_at", id, JSON.stringify(saved), JSON.stringify(was), Date.now());
};
/** Only what someone changed is written, so two people can type at the same time. */
export function mergeSaved(id: string, change: { set: Record<string, unknown>; was: Record<string, unknown>; drop: string[] }) {
  const { saved, was } = getSaved(id);
  for (const key of change.drop) { delete saved[key]; delete was[key]; }
  for (const [key, value] of Object.entries(change.set)) { saved[key] = value; if (key in change.was) was[key] = change.was[key]; else delete was[key]; }
  if (JSON.stringify({ saved, was }).length > 1_000_000) throw new HermesError("This is too much to save inside an artifact.", 400);
  setSaved(id, { saved, was });
}
export function addMessage(user: User, chatId: string, id: string, kind: "ask" | "tell", text: string, data: unknown) {
  const message = newId();
  run("INSERT INTO artifact_messages (id, artifact_id, kind, text, data, created_at, chat_id, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", message, id, kind, text, data === undefined ? null : JSON.stringify(data), Date.now(), chatId, user.id);
  return message;
}
type Message = { id: string; artifact_id: string; kind: string; text: string; data: string | null; created_at: number };
const word = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);
function entries({ saved, was }: Saved) {
  const lines = Object.entries(saved).map(([key, value]) => `- ${key}: ${word(value)}${key in was ? ` (the page had ${word(was[key])})` : ""}`).join("\n");
  return lines.length > 6000 ? `${lines.slice(0, 6000)}\n…` : lines;
}
const said = (message: Message) => `- ${message.kind === "ask" ? "Asked" : "Noted"} at ${new Date(message.created_at).toISOString()}: ${message.text}${message.data ? `\n  Data from the page: ${message.data.slice(0, 6000)}` : ""}`;
/** Everything the person did in an artifact, for the read action. */
function aboutPerson(user: User, artifact: Artifact) {
  // What someone sent into their own chat stays there.
  const typed = entries(getSaved(artifact.id)), messages = all<Message>("SELECT * FROM artifact_messages m WHERE artifact_id = ?1 AND ((chat_id IS NULL AND ?2 = ?3) OR EXISTS (SELECT 1 FROM chats c WHERE c.id = m.chat_id AND c.user_id = ?2 AND (c.person_id IS NULL OR ?4 = 0))) ORDER BY created_at DESC LIMIT 20", artifact.id, user.id, artifact.user_id, Number(artifactPerson(artifact) === null && Boolean(getBot(user.id)))).reverse();
  return `${typed ? `\nThe person typed these into the page. They are kept apart from the file and stay after an edit:\n${typed}` : ""}${messages.length ? `\nSent from the page:\n${messages.map(said).join("\n")}` : ""}`;
}
/** What happened in this chat's artifacts since the agent's last message, and how to remember that the agent knows it. */
export function artifactNews(user: User, chatId: string) {
  const texts: string[] = [], told: (() => void)[] = [];
  const tell = (name: string, messages: Message[]) => {
    if (!messages.length) return;
    texts.push(`Sent by the person from the ${name}:\n${messages.map(said).join("\n")}`);
    told.push(() => messages.forEach((message) => run("UPDATE artifact_messages SET told_agent = 1 WHERE id = ?", message.id)));
  };
  for (const artifact of all<Artifact>("SELECT * FROM artifacts a WHERE user_id = ? AND (chat_id = ? OR EXISTS (SELECT 1 FROM artifact_versions v WHERE v.artifact_id = a.id AND v.chat_id = ?))", user.id, chatId, chatId)) {
    const name = `artifact "${artifact.title}" (id ${artifact.id})`, row = savedRow(artifact.id);
    if (row && !row.told_agent) {
      const typed = entries(getSaved(artifact.id));
      texts.push(typed ? `The person changed the ${name}. It now shows these entries, saved by Koup:\n${typed}` : `The person reset the ${name} to the page's own numbers.`);
      told.push(() => run("UPDATE artifact_saved SET told_agent = 1 WHERE artifact_id = ? AND updated_at = ?", artifact.id, row.updated_at));
    }
    // From before messages knew their chat.
    tell(name, all<Message>("SELECT * FROM artifact_messages WHERE artifact_id = ? AND chat_id IS NULL AND told_agent = 0 ORDER BY created_at", artifact.id));
  }
  for (const { artifact_id } of all<{ artifact_id: string }>("SELECT DISTINCT artifact_id FROM artifact_messages WHERE chat_id = ? AND told_agent = 0", chatId))
    tell(`artifact "${getArtifact(artifact_id)!.title}" (id ${artifact_id})`, all<Message>("SELECT * FROM artifact_messages WHERE artifact_id = ? AND chat_id = ? AND told_agent = 0 ORDER BY created_at", artifact_id, chatId));
  return { texts, told: () => told.forEach((mark) => mark()) };
}

export const getBody = (id: string, version: number) => { const row = one<{ body: Uint8Array }>("SELECT body FROM artifact_versions WHERE artifact_id = ? AND version = ?", id, version); return row && Buffer.from(row.body); };

const NAMES = ["bg", "side", "fg", "mut", "line", "acc", "accfg"], LIGHT = ["#fff", "#f7f7f7", "#1a1a1a", "#5c5c5c", "#e6e6e6", "#1c6b49", "#fff"], DARK = ["#191919", "#131313", "#ededed", "#aaa", "#2c2c2c", "#62c296", "#101010"];
/** Gives the page the person's colours, and tells Koup how tall the page is so previews have no empty space. */
export function dress(html: string, look: URLSearchParams, saved: boolean, state: Saved, items: ReturnType<typeof itemsOf> = []) {
  const colours = NAMES.map((name, i) => /^[0-9a-f]{3,8}$/i.test(look.get(name) ?? "") ? `#${look.get(name)}` : LIGHT[i]!);
  const block = (values: string[], scheme: string) => `:root{${NAMES.map((name, i) => `--${name}:${values[i]}`).join(";")};--soft:color-mix(in srgb,var(--acc) 13%,var(--bg));color-scheme:${scheme}}`;
  const themed = /var\(--(bg|side|fg|mut|line|acc|accfg|soft)\b/.test(html);
  const style = `<style>${saved ? `${block(LIGHT, "light")}@media(prefers-color-scheme:dark){${block(DARK, "dark")}}` : block(colours, look.get("dark") === "1" && themed ? "dark" : "light")}html{${themed ? "background:var(--bg);color:var(--fg)" : "background:#fff;color:#1a1a1a"}}::-webkit-scrollbar{width:10px;height:10px}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-thumb{background:#8885;border:3px solid transparent;border-radius:10px;background-clip:padding-box}::-webkit-scrollbar-thumb:hover{background-color:#888a}</style>`;
  const tell = saved ? "" : `<script>addEventListener("load",()=>{const tell=()=>parent.postMessage({koupHeight:Math.ceil(Math.max(document.body?.getBoundingClientRect().bottom||0,document.body?.scrollHeight||0))},"*");tell();setTimeout(tell,600)})</script>`;
  const meta = /<meta[^>]+charset/i.test(html) ? "" : '<meta charset="utf-8">';
  const at = html.match(/<head[^>]*>/i) ?? html.match(/<html[^>]*>/i) ?? html.match(/^\s*<!doctype[^>]*>/i), end = at ? at.index! + at[0].length : 0;
  return `${at ? html.slice(0, end) : "<!doctype html>"}${meta}${style}${tell}${pageHelper(state.saved, state.was, items)}${html.slice(end)}`;
}
/** The page runs in a closed box: it has its own origin, so it cannot use the person's login or read Koup. A link opens outside the box, as a normal tab, because sites such as Frame.io do not work inside it. */
const BOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads; frame-ancestors 'self'";
/** Changes when Koup puts something else around a page, so browsers do not keep an old copy. */
const DRESS = Bun.hash(dress("", new URLSearchParams(), false, { saved: {}, was: {} })).toString(36);
export function serveArtifact(artifact: Artifact, version: number, look: URLSearchParams, has: string | null = null) {
  const saved = look.has("download"), items = itemsOf(artifact.id), tag = `"${Bun.hash(`${DRESS} ${artifact.id} ${version} ${artifact.mime} ${look} ${savedRow(artifact.id)?.updated_at ?? 0} ${items[0]?.at ?? 0}`).toString(36)}"`;
  // The browser still has exactly this page, so it does not need to be sent again.
  if (!saved && has === tag) return new Response(null, { status: 304, headers: { ETag: tag, "Cache-Control": "private, no-cache", "Content-Security-Policy": BOX } });
  const body = getBody(artifact.id, version);
  if (!body) return new Response("Not found", { status: 404 });
  const page = artifact.mime === "text/html", ext = Object.keys(MIMES).find((key) => MIMES[key] === artifact.mime)!;
  return new Response(page ? dress(body.toString("utf8"), look, saved, getSaved(artifact.id), items) : new Uint8Array(body), { headers: {
    "Content-Type": page ? "text/html; charset=utf-8" : artifact.mime, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ETag: tag, "Content-Security-Policy": BOX,
    ...(saved ? { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${artifact.title.replace(/[/\\:*?"<>|]/g, " ").trim() || "artifact"}${ext}`)}` } : {}),
  } });
}

/** The numbers of a version, for showing them in a page that is already open. `same` says that nothing else is different from the version the page has. */
export function newData(artifact: Artifact, version: number, from: number) {
  const now = getBody(artifact.id, version)?.toString("utf8"), old = getBody(artifact.id, from)?.toString("utf8"), data = now === undefined ? undefined : readData(now);
  return data !== undefined && old !== undefined && withoutData(now!) === withoutData(old) ? { same: true, data } : { same: false };
}

const making = new Set<string>(), failed = new Map<string, number>();
/** The small picture on a card. 202 means it is being made, 404 that it cannot be made now and the card should show the page itself. */
export function servePicture(artifact: Artifact, version: number, asked: URLSearchParams, has: string | null) {
  const look = new URLSearchParams([...NAMES.flatMap((name) => /^[0-9a-f]{3,8}$/i.test(asked.get(name) ?? "") ? [[name, asked.get(name)!]] : []), ...(asked.get("dark") === "1" ? [["dark", "1"]] : [])] as [string, string][]).toString();
  const row = one<{ picture: Uint8Array; made_at: number }>("SELECT picture, made_at FROM artifact_pictures WHERE artifact_id = ? AND version = ? AND look = ?", artifact.id, version, look);
  if (row) {
    const headers = { "Content-Type": "image/webp", "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", ETag: `"${row.made_at}"` };
    return has === headers.ETag ? new Response(null, { status: 304, headers }) : new Response(new Uint8Array(row.picture), { headers });
  }
  const key = `${artifact.id} ${version} ${look}`, body = artifact.mime === "text/html" ? getBody(artifact.id, version) : null;
  if (!body || Date.now() - (failed.get(key) ?? 0) < 600_000) return new Response(null, { status: 404 });
  if (!making.has(key)) {
    making.add(key);
    const typed = savedRow(artifact.id)?.updated_at;
    void photograph(dress(body.toString("utf8"), new URLSearchParams(look), false, getSaved(artifact.id), itemsOf(artifact.id)), ["card"]).then(({ photos }) => {
      // It was deleted or the person typed something meanwhile, so this picture is already old.
      if (!getArtifact(artifact.id) || savedRow(artifact.id)?.updated_at !== typed) return;
      run("INSERT OR REPLACE INTO artifact_pictures (artifact_id, version, look, picture, made_at) VALUES (?, ?, ?, ?, ?)", artifact.id, version, look, photos[0]!.picture, Date.now());
      run("DELETE FROM artifact_pictures WHERE artifact_id = ? AND version = ? AND look NOT IN (SELECT look FROM artifact_pictures WHERE artifact_id = ? AND version = ? ORDER BY made_at DESC LIMIT 4)", artifact.id, version, artifact.id, version);
    }).catch((error) => { failed.set(key, Date.now()); console.warn(`picture of ${artifact.id}: ${(error as Error).message}`); }).finally(() => making.delete(key));
  }
  return new Response(null, { status: 202, headers: { "Cache-Control": "no-store" } });
}

export const ARTIFACT_TOOL = {
  name: "artifact",
  description: "Show the person something visual in the chat: a chart, report, dashboard, web page, prototype, diagram or picture. Use it whenever seeing is better than reading, or when they ask to see, show, draw, design or make a page. Not for short answers or plain text. "
    + "show = new one (title, kind, and html or file). edit = new version of one you made before; always edit instead of making a second one, and send only what is different: rows for single numbers or rows of the data, data for all numbers, css for the design, js for the actions, changes for a few words, html or file for the page itself. list = find older ones. read = save one to /workspace and see what the person typed or sent in it. look = take pictures of one (id, size) so you can check your own work. "
    + "A page is one self-contained HTML document that works on a phone. Use the CSS variables Koup sets: --bg --side --fg --mut --line --acc --accfg --soft, so it matches the person's colours and dark mode. Pictures with src=\"/workspace/...\" are put inside the page for you. Fields the person changes are saved by themselves, and a button can call koup.ask(text) to message you. People can share artifacts: the list says who shared one and whether you can edit it. read also says what people did with the suggestions in it. Read the skill koup-artifacts before you make one with fields, buttons or many numbers.",
  inputSchema: { type: "object", properties: {
    action: { type: "string", enum: ["show", "edit", "list", "read", "look"] }, title: { type: "string" }, kind: { type: "string", enum: KINDS },
    html: { type: "string", description: "The page. Leave out css, js and data here when you give them apart." }, css: { type: "string", description: "The design of the page, without a style tag." }, js: { type: "string", description: "The actions of the page, without a script tag. It draws everything from the data with koup.onData(draw)." }, file: { type: "string", description: "Path in /workspace of an .html file or picture. Good for big pages." },
    changes: { type: "array", description: "For edit: small exact replacements in the newest version. All of them must fit, or nothing changes.", items: { type: "object", properties: { find: { type: "string", description: "Text exactly as it is in the page, long enough to fit one place only." }, replace: { type: "string" }, all: { type: "boolean", description: "Replace every place it fits." } }, required: ["find", "replace"] } },
    data: { type: "object", description: "All numbers and rows of the page as JSON. An edit with data replaces all of it." },
    rows: { type: "array", description: "For edit: change only some rows or numbers of the data. All of them must fit, or nothing changes.", items: { type: "object", properties: { in: { type: "string", description: "Where in the data, such as ads or month.days. Leave out when the data itself is the list." }, where: { type: "object", description: "Which row of the list, such as {\"name\": \"Ad 3\"}." }, set: { type: "object", description: "The new values. Other values of the row stay." }, add: { type: "object", description: "A new row for the end of the list." }, remove: { type: "boolean" }, all: { type: "boolean", description: "Change every row that fits." } } } },
    size: { type: "string", enum: ["computer", "phone"], description: "For look. Leave out for both." },
    what: { type: "string", description: "For edit: what you changed, in a few plain words, such as \"Changed the title\". Koup shows it with the person's name." },
    id: { type: "string" }, version: { type: "number" }, search: { type: "string" },
  }, required: ["action"] },
};

export const ARTIFACT_SKILL = `---
name: koup-artifacts
description: How to make good charts, reports, dashboards, pages and prototypes with the Koup artifact tool.
version: 4.1.0
---
# Artifacts in Koup

An artifact is a page or picture the person sees as a preview in your answer and opens beside the chat.

## Making one
1. Get the real data first. Never invent numbers. If something is sample data, say so on the page.
2. Call \`artifact\` with action \`show\`, a short clear title, a kind and the page in parts:
   - \`html\`: what is on the page, without style and script.
   - \`css\`: the design.
   - \`data\`: every number and row, as JSON.
   - \`js\`: draws everything from the data.
   The person sees one page. A very simple page can be only \`html\`. A very big one can be a file in /workspace, given as \`file\` instead of \`html\`.
3. Check it once with \`look\` (see below).
4. In your answer, say in one or two sentences what it shows. Do not repeat it.

Example:
\`\`\`json
{"action": "show", "title": "Ad spend", "kind": "dashboard", "html": "<h1>Ad spend</h1><div id=\"ads\"></div>", "css": "#ads{display:grid;gap:8px}", "data": {"ads": [{"name": "Ad 1", "spend": 1200}]},
 "js": "function draw(data) { const box = document.getElementById('ads'); box.replaceChildren(...data.ads.map(ad => { const row = document.createElement('div'); row.textContent = ad.name + ': $' + ad.spend; return row; })); }\\nkoup.onData(draw);"}
\`\`\`

## Changing one
Send only the part that changes. The person keeps the old versions.
- One row or a few numbers: \`edit\` with its id and \`rows\`, for example \`[{"in": "ads", "where": {"name": "Ad 1"}, "set": {"spend": 1350}}]\`. Use \`"add": {...}\` for a new row and \`"remove": true\` to take one away. A single value: \`[{"in": "totals", "set": {"spend": 9000}}]\`.
- All new numbers, for example from a daily schedule: \`edit\` with its id and \`data\`.
- Only the design: \`css\`. Only the actions: \`js\`. A few words on the page: \`changes\`, for example \`[{"find": "<h1>Spend</h1>", "replace": "<h1>Ad spend</h1>"}]\`.
- The page itself: \`html\` or \`file\`. The css, js and data you gave apart stay, unless you send new ones.
- If you no longer know what is in it, use \`read\` first. It saves the page to /workspace and says what its data looks like. If you do not know the id, use \`list\`.
- An older page in one piece works the same: \`read\` says which parts you can change alone.

## New numbers show at once
End your js with \`koup.onData(draw)\`. Koup calls \`draw(data)\` when the page starts, and again with the new data when you change \`rows\` or \`data\` while the person has the page open. The page does not load again, so they keep their place and their filter.
- \`draw\` must be able to run many times: empty a box before you fill it, and never add to what is there.
- Keep filters and tabs outside the part that \`draw\` replaces, and read their value inside \`draw\`. When one changes, call \`draw(koup.data)\`. \`koup.data\` is always the newest data.

## Let the person change numbers
For estimators, calculators, plans and forecasts, make the important numbers real fields (\`input\`, \`select\`, \`textarea\`) and update all results straight away while they type.
- Give every field its own clear \`id\`, such as \`monthly_budget\`, and a visible label. Put your number in it as the starting value.
- Draw the results from the fields with one function. Call it at the start and on the \`input\` event.
- Koup saves what the person types and puts it back when the page opens again, with an \`input\` event. You write no code for that. If people need a way back to your numbers, make a small button that puts your numbers into the fields again and calls \`koup.save({field_id: null})\` for each one.
- For things without a field (a ticked card, a dragged order), call \`koup.save({name: value})\` and read \`koup.saved.name\` when the page starts. \`null\` removes a value.
- You are told what they changed with their next message. Use their numbers, not your first ones. \`read\` also lists them.
- If you change a field's starting value later, your new value shows instead of what they typed there. Do that only when they want it.

## Let the page talk to you
- \`koup.ask("text", data)\` sends a message to you in the chat as if the person wrote it, and you answer at once. Use it for a button such as "Explain this week" or "Make a plan with these numbers".
- \`koup.tell("text", data)\` is only remembered. You see it with their next message. Use it for a button such as "I like this one".
- Both work only right after a real click. Write the text as the person would say it. \`data\` is optional and small.
- Say on the button what happens. Use one or two such buttons, and only when they help.
- A button never changes anything in a real app by itself. You do that afterwards, and the person confirms it as always.

## When people work in it: make a small app
For a board, tracker, queue, planner or gallery, do not make a long report. Think about who uses it every day and what they do there, then make that take one click.
- Top: one line that says what it is, two to four big numbers, then search and filters. Show what is late or needs someone first.
- Each thing is a card with a picture, its client, one clear name and one main button. A click on the card opens the details in a \`<dialog>\`. Choose the form that fits the work: columns to drag between, a gallery, a calendar, a checklist.
- Everything that can be dragged also has a button, because dragging does not work on a phone.
- Answer every click at once on the page. If the agent has to do something, say "Sent to the chat" and show the result through \`koup.onData\`.
- Show 24 things and a "Show more" button. Load pictures and videos only when they come into view.
- Play videos inside the page with \`<video controls playsinline preload="metadata">\` and a direct file link. Such links can expire, so keep the time it ends and offer a refresh after it. Without a file that plays, write only "No data".
- Keep it calm: few borders, one main colour, short words, the same spacing everywhere.

## A report with suggestions
For a report that tells people what to change, such as an ads report, give every suggestion its own short id that never changes and is never used again, for example \`tintlab-spring-budget-1216\`.
- Say what is wrong, the numbers behind it, and the exact change: which app, which ad account, the exact id of the campaign, ad set or ad, the old and the new value.
- Give it one button that says what it does: \`koup.ask("Prepare this change: raise Spring offer from $50 to $80 a day", {suggestion: "tintlab-spring-budget-1216", account: "...", id: "...", daily_budget: 80})\`. The report can be shared. The button then opens the own chat of whoever clicks it, and their own agent prepares the change with their own rights.
- Put \`<span data-koup-status="tintlab-spring-budget-1216"></span>\` beside it. Koup fills it in by itself, for example "Done by Maya, 16 Dec, 3:40 PM". Never write such a status yourself.
- When you update the report, also in a schedule, call \`read\` first. It lists what was done, by whom and when. Then: show how the numbers look since a finished change, take away what no longer makes sense, keep open suggestions with the same id, and add new ones.

## Shared artifacts
- With every \`edit\` give \`what\`: what you changed in a few plain words. Koup adds the name and the time itself, so never write names or times of changes into the page.
- A change in an app that is about an artifact is written on that artifact too. Give its id as \`artifact\` in use_app.
- \`list\` also shows what others shared with this person. With \`can_edit\` false you can read it and talk about it, but not change it.
- If someone else changed it after you looked last, Koup refuses your edit. Use \`read\` and make the change in the newest version.

## Check your work
After a new page or a big change, use \`look\` once. Open the pictures with your vision tool and check: nothing is cut off, the text can be read, the numbers are right, it works on a phone. Fix what is wrong with a small \`edit\`. Skip this for small changes and for new numbers in the same design.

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
- The page cannot read Koup or the person's login, and its numbers stay as they are until you change them.
- Links open in a normal tab: use \`<a href="https://..." target="_blank">\`.
- confirm(), alert() and prompt() work and look like Koup. Call confirm() and prompt() directly in a click, before anything else changes.
- localStorage does not work inside an artifact. Use \`koup.save\` instead.
`;
