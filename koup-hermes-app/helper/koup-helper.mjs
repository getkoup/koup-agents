#!/usr/bin/env node
// The Koup helper. It runs on your own computer and shows your Claude Code and Codex sessions in your Koup.
//
// What it does:  it reads the session files of Claude Code (~/.claude*/projects) and Codex (~/.codex/sessions) and sends them to the one Koup you connected.
//                It only sends to that Koup, and only for the programs you connected. Things that look like keys or passwords are hidden first. That catches most of them, not every one.
// What it saves: ~/.koup/computer.json (which Koup, and a key only for this computer) and a small background service, so it also runs after a restart.
// What it never does: it changes nothing in Claude Code or Codex, never reads their logins, and cannot run anything that Koup sends. It only looks.
//
//   connect <address> <code>   connects this computer        status   says whether it is connected
//   run                        what the service runs         remove   stops it and removes the service and the key
import { createHash, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform, userInfo } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOME = process.env.KOUP_HELPER_HOME ?? homedir(), DIR = join(HOME, ".koup"), CONFIG = join(DIR, "computer.json"), SELF = fileURLToPath(import.meta.url);
const UNIT = join(HOME, ".config/systemd/user/koup-helper.service"), PLIST = join(HOME, "Library/LaunchAgents/com.koup.helper.plist"), LABEL = "com.koup.helper";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const quiet = (work, other) => { try { return work(); } catch { return other; } };

// ---------- what is hidden ----------
const HIDDEN = "[hidden]";
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, /\bgh[pousr]_[A-Za-z0-9]{20,}/g, /\bgithub_pat_\w{20,}/g, /\bglpat-[\w-]{16,}/g, /\bnpm_[A-Za-z0-9]{20,}/g, /\bxox[a-z]-[\w-]{10,}/g, /\bxapp-[\w-]{10,}/g,
  /\bA[KS]IA[0-9A-Z]{16}\b/g, /\bAIza[\w-]{30,}/g, /\bya29\.[\w.-]{20,}/g, /\bEAA[A-Za-z0-9]{40,}/g, /\bpit-[0-9a-f-]{30,}/g, /\bhf_[A-Za-z0-9]{20,}/g, /\bSG\.[\w-]{16,}\.[\w-]{16,}/g, /\bwhsec_[A-Za-z0-9]{16,}/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{4,}/g,
];
export function hide(text) {
  let out = String(text ?? "");
  for (const one of SECRETS) out = out.replace(one, HIDDEN);
  return out.replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{12,}/gi, `$1 ${HIDDEN}`)
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@"']*):[^\s/@"']+@/gi, `$1:${HIDDEN}@`)
    .replace(/([?&](?:key|token|code|secret|signature|sig|access_token|api_key)=)[^\s&"'#]{6,}/gi, `$1${HIDDEN}`)
    .replace(/((?:secret|token|passw(?:or)?d|passwd|pwd|passphrase|credentials?|api[_-]?key|private[_-]?key|access[_-]?key|[a-z0-9]_key|cookie)[\w-]*\\?["'`]?\]?\s*[:=]\s*\\?["'`]?)(?!\[hidden\])([^\s"'`,;&(){}\\]{6,})(?!\()/gi, `$1${HIDDEN}`)
    .replace(/((?:--?(?:password|token|secret|api-key|pass))\s+["']?)(?!\[hidden\])[^\s"'-][^\s"']{5,}/gi, `$1${HIDDEN}`);
}
const cut = (text, most) => text.length > most ? `${text.slice(0, most)}…` : text;
/** Hidden before it is cut, so half a key cannot slip through. A very long text is cut roughly first. */
const safe = (text, most) => cut(hide(cut(String(text ?? ""), most * 3 + 5000)), most).trim();
const line = (text, most = 120) => safe(String(text ?? "").trim().split("\n")[0], most);

// ---------- from a session file to what a person can read ----------
const LONG = 20_000, SHORT = 1500;
const when = (value, other) => { const at = Date.parse(value); return Number.isFinite(at) ? at : other; };
const texts = (content) => typeof content === "string" ? content : (content ?? []).filter((one) => /^(input_|output_)?text$/i.test(one?.type)).map((one) => one.text ?? "").join("\n");
const short = (path, folder) => { const text = String(path ?? "").replace(/^file:\/\//, ""), inside = folder && text.startsWith("/") ? relative(folder, text) : text; return inside.startsWith("..") ? text.replace(HOME, "~") : inside || text; };

/** What one tool of Claude Code did, in a few words, and the details behind it. */
function claudeDid(name, input = {}, folder) {
  const json = () => Object.keys(input).length ? JSON.stringify(input, null, 1) : "";
  if (name === "Bash") return [input.description || `Ran ${String(input.command ?? "").split("\n")[0]}`, input.command];
  if (name === "Read") return [`Read ${short(input.file_path, folder)}`];
  if (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(name)) return [`${name === "Write" ? "Wrote" : "Changed"} ${short(input.file_path ?? input.notebook_path, folder)}`, input.new_string ?? input.content ?? input.new_source ?? input.edits?.map((one) => one.new_string).join("\n\n")];
  if (name === "Grep" || name === "Glob") return [`Searched for ${input.pattern ?? ""}`];
  if (name === "WebSearch") return [`Searched the web for ${input.query ?? ""}`];
  if (name === "WebFetch") return [`Opened ${input.url ?? "a page"}`];
  if (name === "Agent" || name === "Task") return [`Started a helper: ${input.description ?? ""}`, input.prompt];
  if (name === "Skill") return [`Used the skill ${input.skill ?? ""}`];
  if (name === "TodoWrite" || name.startsWith("Task")) return ["Updated its list"];
  if (name === "AskUserQuestion") return ["Asked you a question", input.questions?.map((one) => one.question).join("\n")];
  const [, server, tool] = name.match(/^mcp__(.+?)__(.+)$/) ?? [];
  return [server ? `Used ${server.replace(/^claude_ai_/, "").replaceAll("_", " ")}: ${tool.replaceAll("_", " ")}` : `Used ${name}`, json()];
}
/** Words the program put there itself, not the person. */
const NOT_SAID = /^\s*(<(task-notification|local-command|command-|system-reminder|bash-|user-prompt-submit-hook|environment_context|user_instructions|turn_aborted|subagent_notification|recommended_plugins|INSTRUCTIONS)|# AGENTS\.md instructions|Caveat: The messages below|\[Request interrupted)/;
const said = (text) => NOT_SAID.test(text) ? "" : text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();

/** `reads` remembers which calls only read a file: what stands in the file is never sent. */
export function claudeItems(row, folder, reads = new Set()) {
  const at = when(row.timestamp, Date.now()), out = [];
  if (row.isSidechain) return out;
  if (row.type === "system" && row.subtype === "compact_boundary") return [{ k: "note", text: "The older part was summed up to make room", at }];
  if (row.type !== "user" && row.type !== "assistant") return out;
  const content = row.message?.content, blocks = typeof content === "string" ? [{ type: "text", text: content }] : content ?? [];
  let pictures = 0;
  for (const block of blocks) {
    if (block.type === "tool_result") {
      const read = reads.delete(block.tool_use_id) || Boolean(row.toolUseResult?.file), text = read ? "" : safe(texts(block.content), SHORT);
      if (text || block.is_error) out.push({ k: "out", id: block.tool_use_id, text, ...(block.is_error ? { bad: true } : {}), at });
    } else if (block.type === "tool_use") {
      if (block.name === "Read") reads.add(block.id);
      if (block.name === "ToolSearch") continue;
      const [text, more] = claudeDid(block.name, block.input, folder);
      out.push({ k: "did", id: block.id, text: line(text, 200), ...(more ? { more: safe(more, SHORT) } : {}), at });
    } else if (block.type === "image" || block.type === "document") pictures++;
    else if (block.type === "text" && row.type === "assistant") { const text = safe(block.text, LONG); if (text) out.push({ k: "says", text, at }); }
    else if (block.type === "text" && !row.isMeta && !row.isCompactSummary) {
      if (/^\s*\[Request interrupted/.test(block.text)) { out.push({ k: "note", text: "Stopped", at }); continue; }
      const text = safe(said(block.text), LONG); if (text) out.push({ k: "you", text, at });
    }
  }
  if (pictures && !row.isMeta) out.push({ k: "you", text: pictures === 1 ? "(a picture or file)" : `(${pictures} pictures or files)`, at });
  return out;
}

export function codexItems(row, folder) {
  const at = when(row.timestamp, Date.now()), data = row.payload ?? {};
  if (row.type === "compacted") return [{ k: "note", text: "The older part was summed up to make room", at }];
  if (row.type !== "event_msg") return [];
  if (data.type === "turn_aborted") return [{ k: "note", text: "Stopped", at }];
  // Older versions of Codex.
  if (data.type === "user_message") { const text = safe(said(data.message ?? ""), LONG); return text ? [{ k: "you", text, at }] : []; }
  if (data.type === "agent_message") { const text = safe(data.message, LONG); return text ? [{ k: "says", text, at }] : []; }
  if (data.type !== "item_completed") return [];
  const item = data.item ?? {}, did = (text, more, result, bad) => [{ k: "did", id: item.id, text: line(text, 200), ...(more ? { more: safe(more, SHORT) } : {}), at }, ...(result || bad ? [{ k: "out", id: item.id, text: safe(result ?? "", SHORT), ...(bad ? { bad: true } : {}), at }] : [])];
  if (item.type === "UserMessage") {
    const text = safe(said(texts(item.content)), LONG), pictures = (item.content ?? []).filter((one) => /image/i.test(one?.type)).length;
    return [...(text ? [{ k: "you", text, at }] : []), ...(pictures ? [{ k: "you", text: pictures === 1 ? "(a picture)" : `(${pictures} pictures)`, at }] : [])];
  }
  if (item.type === "AgentMessage") { const text = safe(texts(item.content), LONG); return text ? [{ k: "says", text, at }] : []; }
  if (item.type === "CommandExecution") {
    const parts = item.parsed_cmd ?? [], command = Array.isArray(item.command) ? item.command.at(-1) : item.command, reads = parts.length > 0 && parts.every((one) => one.type === "read"), bad = Boolean(item.exit_code);
    if (reads) return did(`Read ${parts.map((one) => short(one.path ?? one.name, folder)).join(", ")}`, "", "", bad);
    if (parts.length > 0 && parts.every((one) => one.type === "search")) return did(`Searched for ${parts.map((one) => one.query ?? "").join(", ")}`, command, "", bad);
    // A command that reads a file among other things shows only what it did.
    return did(`Ran ${command ?? "a command"}`, command, parts.some((one) => one.type === "read") ? "" : item.aggregated_output, bad);
  }
  if (item.type === "FileChange") { const files = Array.isArray(item.changes) ? item.changes.map((one) => one.path) : Object.keys(item.changes ?? {}); return did(`Changed ${files.map((path) => short(path, folder)).join(", ") || "files"}`, "", "", item.status === "failed"); }
  if (item.type === "McpToolCall") return did(`Used ${item.server}: ${String(item.tool).replaceAll("_", " ")}`, JSON.stringify(item.arguments ?? {}, null, 1), texts(item.result?.content), item.status === "failed");
  if (item.type === "Extension" && /search/.test(item.kind ?? "")) return did(`Searched the web for ${item.query || item.action?.queries?.[0] || ""}`);
  if (item.type === "ImageView") return did(`Looked at ${short(item.path, folder)}`);
  if (item.type === "CollabAgentToolCall") return did("Worked with a helper");
  return [];
}

// ---------- finding the sessions ----------
const list = (dir) => quiet(() => readdirSync(dir, { withFileTypes: true }), []);
const size = (path) => quiet(() => statSync(path), null);
/** Folders of Claude Code: some people have more than one. The same folder behind a link counts once. */
function claudeDirs(extra) {
  const all = [...list(HOME).filter((one) => one.name === ".claude" || one.name.startsWith(".claude-")).map((one) => join(HOME, one.name)), ...(extra ?? [])];
  return [...new Set(all.filter((dir) => existsSync(join(dir, "projects"))).map((dir) => quiet(() => realpathSync(dir), dir)))];
}
function files(config, kinds) {
  const found = [];
  if (kinds.includes("claude")) for (const dir of claudeDirs(config.claude)) for (const project of list(join(dir, "projects"))) if (project.isDirectory()) for (const one of list(join(dir, "projects", project.name))) if (one.isFile() && one.name.endsWith(".jsonl")) found.push({ kind: "claude", ref: one.name.slice(0, -6), path: join(dir, "projects", project.name, one.name) });
  if (kinds.includes("codex")) {
    const walk = (dir) => { for (const one of list(dir)) if (one.isDirectory()) walk(join(dir, one.name)); else if (/^rollout-.*\.jsonl$/.test(one.name)) found.push({ kind: "codex", ref: one.name.match(/([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/)?.[1] ?? one.name.slice(8, -6), path: join(dir, one.name) }); };
    for (const name of ["sessions", "archived_sessions"]) walk(join(config.codex ?? join(HOME, ".codex"), name));
  }
  return found;
}
/** Sessions of Claude Code that are open now. Only these small files are read, never the keys beside them. */
function openClaude(config) {
  const open = new Map();
  for (const dir of claudeDirs(config.claude)) for (const one of list(join(dir, "sessions"))) {
    if (!/^\d+\.json$/.test(one.name)) continue;
    const data = quiet(() => JSON.parse(readFileSync(join(dir, "sessions", one.name), "utf8")), null);
    if (data?.sessionId && quiet(() => process.kill(data.pid, 0), false)) open.set(data.sessionId, data);
  }
  return open;
}
function readAt(path, from, most) {
  const file = openSync(path, "r");
  try { const buffer = Buffer.allocUnsafe(Math.max(0, Math.min(most, fstatSync(file).size - from))); let got = 0; while (got < buffer.length) { const more = readSync(file, buffer, got, buffer.length - got, from + got); if (!more) break; got += more; } return buffer.subarray(0, got); } finally { closeSync(file); }
}
const rows = (buffer) => buffer.toString("utf8").split("\n").flatMap((text) => text.length > 1 && text[0] === "{" ? quiet(() => [JSON.parse(text)], []) : []);
const HEAD = 256 * 1024, TAIL = 192 * 1024;

/** The name, folder and state of a session, from the start and the end of its file. */
export function about(file, info, old, names) {
  const head = old?.head ?? {}, last = rows(readAt(file.path, Math.max(0, info.size - TAIL), TAIL)), now = { ...file, size: info.size, mtime: info.mtimeMs, head };
  if (!head.first || !head.folder) {
    for (const row of rows(readAt(file.path, 0, HEAD))) {
      head.folder ??= row.cwd ?? (row.type === "session_meta" || row.type === "turn_context" ? row.payload?.cwd : undefined);
      if (row.type === "session_meta" && (row.payload?.thread_source === "subagent" || row.payload?.source?.subagent)) head.skip = true;
      head.first ??= (file.kind === "claude" ? claudeItems(row, "") : codexItems(row, "")).find((item) => item.k === "you" && !item.text.startsWith("("))?.text;
    }
  }
  const at = last.reduce((most, row) => ["user", "assistant", "event_msg", "response_item"].includes(row.type) ? Math.max(most, when(row.timestamp, 0)) : most, 0);
  now.at = at || old?.at || Math.round(info.mtimeMs);
  if (file.kind === "claude") {
    now.title = last.findLast((row) => row.type === "custom-title" && row.customTitle)?.customTitle ?? last.findLast((row) => row.type === "ai-title" && row.aiTitle)?.aiTitle ?? old?.title;
    head.first ??= last.findLast((row) => row.type === "last-prompt" && row.lastPrompt && !NOT_SAID.test(row.lastPrompt))?.lastPrompt;
  } else {
    now.title = names?.get(file.ref) ?? old?.title;
    const turn = last.findLast((row) => row.type === "event_msg" && ["task_started", "task_complete", "turn_aborted"].includes(row.payload?.type))?.payload.type;
    now.turn = turn ?? old?.turn;
  }
  return now;
}
/** Codex does not write down which sessions are open, so a quiet one counts as closed after a while. */
const CODEX_WORKS = 30 * 60_000, CODEX_OPEN = 10 * 60_000;
function stateOf(one, open) {
  if (one.kind === "claude") { const found = open.get(one.ref); return !found ? "past" : found.status === "busy" ? "work" : "open"; }
  const calm = Date.now() - one.at;
  return one.turn === "task_started" ? calm < CODEX_WORKS ? "work" : "past" : calm < CODEX_OPEN ? "open" : "past";
}

// ---------- sending ----------
class Gone extends Error {}
async function call(config, path, body, wait = 60_000) {
  const answer = await fetch(`${config.url}/api/computer/${path}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}) }, signal: AbortSignal.timeout(wait) });
  const data = await answer.json().catch(() => null);
  if (answer.status === 410 && data?.gone) throw new Gone("This computer was disconnected in Koup.");
  if (!answer.ok || !data) throw new Error(data?.error ?? `Koup answered with ${answer.status}.`);
  return data;
}
const PART = 4 * 1024 * 1024, HUGE = 256 * 1024 * 1024, MOST = 150;

export async function run(config, { stopped = () => false } = {}) {
  const known = new Map(), told = new Map(), reads = new Map();
  let orders = null, listed = 0, all = [], names = new Map(), namesAt = 0, keys = "";
  const key = (one) => `${one.kind}:${one.ref}`, follow = (answer) => {
    if (!orders || JSON.stringify([orders.auto, orders.want, orders.kinds]) !== JSON.stringify([answer.auto, answer.want, answer.kinds])) for (const one of known.values()) one.refused = false;
    if (orders?.stamp !== answer.stamp) for (const one of known.values()) { one.sent = undefined; one.stuck = undefined; }
    orders = { stamp: answer.stamp, auto: answer.auto, want: answer.want, kinds: answer.kinds };
  };
  /** Looks which files are new or longer. All of them every five seconds, the ones in use every second. */
  const look = () => {
    const open = orders.kinds.includes("claude") ? openClaude(config) : new Map(), full = Date.now() - listed > 5000;
    if (full) {
      all = files(config, orders.kinds); listed = Date.now();
      const index = join(config.codex ?? join(HOME, ".codex"), "session_index.jsonl"), info = size(index);
      if (info && info.mtimeMs !== namesAt) { namesAt = info.mtimeMs; names = new Map(rows(quiet(() => readFileSync(index), Buffer.alloc(0))).map((row) => [row.id, row.thread_name])); }
      const here = new Set(all.map(key)); for (const id of known.keys()) if (!here.has(id)) known.delete(id);
    }
    for (const file of all) {
      const old = known.get(key(file));
      if (!full && old && Date.now() - old.mtime > 600_000 && !open.has(file.ref) && !orders.want.includes(key(file))) continue;
      const info = size(file.path); if (!info) continue;
      // The same session can lie in two folders. The newer file counts.
      if (old && old.path !== file.path && info.mtimeMs <= old.mtime) continue;
      const state = old && { sent: old.sent, stuck: old.stuck, refused: old.refused };
      if (!old || old.path !== file.path || old.size !== info.size || old.mtime !== info.mtimeMs) known.set(key(file), { ...quiet(() => about(file, info, old?.path === file.path ? old : null, names), { ...file, size: info.size, mtime: info.mtimeMs, head: {}, at: info.mtimeMs }), ...state });
      else if (file.kind === "codex") old.title = names.get(file.ref) ?? old.title;
    }
    return open;
  };
  const tell = async (open) => {
    const news = [];
    for (const [id, one] of known) {
      if (one.head.skip || !one.head.first) continue;
      const row = { kind: one.kind, ref: one.ref, title: line(one.title || one.head.first, 90), folder: basename(one.head.folder ?? "") || "~", state: stateOf(one, open), at: one.at }, text = JSON.stringify(row);
      if (told.get(id) !== text) news.push([id, row, text]);
    }
    // Koup forgets the names of sessions that are no longer on this computer. What it saved stays.
    const now = JSON.stringify([...known.keys()].sort()), print = createHash("sha256").update(now).digest("hex"), there = print === keys ? undefined : [...known.keys()];
    for (let i = 0; i < news.length || (i === 0 && there); i += 200) {
      const some = news.slice(i, i + 200);
      follow(await call(config, "list", { rows: some.map(([, row]) => row), ...(i === 0 && there ? { there } : {}) }));
      for (const [id, , text] of some) told.set(id, text);
    }
    keys = print;
  };
  const due = (one) => !one.head.skip && one.head.first && !one.refused && one.sent !== one.size && one.stuck !== one.size && (orders.want.includes(key(one)) || (orders.auto !== null && one.at > orders.auto));
  const next = () => [...known.values()].filter(due).sort((a, b) => Number(orders.want.includes(key(b))) - Number(orders.want.includes(key(a))) || b.at - a.at)[0];
  const send = async (one) => {
    const id = key(one);
    if (one.sent === undefined) { const answer = await call(config, "part", { kind: one.kind, ref: one.ref, from: -1, to: -1, items: [] }); follow(answer); if (!answer.take) { one.refused = true; return; } one.sent = answer.pos; }
    const reset = one.sent > one.size, from = reset ? 0 : one.sent;
    let most = PART, buffer = readAt(one.path, from, most);
    while (buffer.lastIndexOf(10) < 0 && buffer.length === most && most < HUGE) buffer = readAt(one.path, from, most *= 4);
    const seen = reads.get(id) ?? new Set(), items = []; reads.set(id, seen);
    let to = from, at = 0;
    for (let end; items.length < MOST && (end = buffer.indexOf(10, at)) >= 0; at = end + 1) { for (const row of rows(buffer.subarray(at, end))) items.push(...(quiet(() => one.kind === "claude" ? claudeItems(row, one.head.folder, seen) : codexItems(row, one.head.folder), []))); to = from + end + 1; }
    // The last line is still being written. It is read again when the file is longer.
    if (to === from && !reset) { one.stuck = one.size; return; }
    const answer = await call(config, "part", { kind: one.kind, ref: one.ref, from, to, reset, items: items.map((item) => ({ ...item, at: Math.round(item.at) })) });
    follow(answer); one.sent = answer.pos; if (!answer.take) one.refused = true;
  };
  /** Waits at Koup, so a session that someone opens there comes right away. */
  const hear = async () => { while (!stopped()) try { if (orders) follow(await call(config, "next", { have: orders })); else await sleep(200); } catch (error) { if (error instanceof Gone) return; await sleep(5000); } };
  follow(await call(config, "list", { rows: [] }));
  void hear();
  for (let bad = 0; !stopped();) try {
    await tell(look());
    const until = Date.now() + 900; let one;
    while (Date.now() < until && !stopped() && (one = next())) try { await send(one); } catch (error) { if (error?.code !== "ENOENT") throw error; one.refused = true; }
    bad = 0; await sleep(one ? 50 : 1000);
  } catch (error) {
    if (error instanceof Gone) throw error;
    // Koup may have started again and forgotten something, so everything is told once more.
    if (!bad++) console.error(`Koup cannot be reached: ${error.message}`);
    told.clear(); keys = ""; for (const one of known.values()) one.sent = undefined;
    await sleep(Math.min(60_000, 2000 * bad));
  }
}

// ---------- setting up ----------
const load = () => quiet(() => JSON.parse(readFileSync(CONFIG, "utf8")), null);
function save(config) { mkdirSync(DIR, { recursive: true, mode: 0o700 }); writeFileSync(`${CONFIG}.new`, JSON.stringify(config, null, 1), { mode: 0o600 }); renameSync(`${CONFIG}.new`, CONFIG); chmodSync(CONFIG, 0o600); }
const shell = (...parts) => execFileSync(parts[0], parts.slice(1), { stdio: ["ignore", "pipe", "pipe"] }).toString();
const xml = (text) => text.replace(/[&<>]/g, (one) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[one]);
/** Starts it in the background now, and after every restart of the computer. Returns what a person should know. */
function install() {
  if (platform() === "linux" && quiet(() => shell("systemctl", "--user", "show-environment"), null) !== null) {
    mkdirSync(join(UNIT, ".."), { recursive: true });
    writeFileSync(UNIT, `[Unit]\nDescription=Koup helper: shows Claude Code and Codex sessions in Koup\n\n[Service]\nExecStart="${process.execPath}" "${SELF}" run\nRestart=on-failure\nRestartSec=10\nNice=10\n\n[Install]\nWantedBy=default.target\n`);
    shell("systemctl", "--user", "daemon-reload"); shell("systemctl", "--user", "enable", "koup-helper"); shell("systemctl", "--user", "restart", "koup-helper");
    return `It runs in the background as the service "koup-helper".`;
  }
  if (platform() === "darwin") {
    mkdirSync(join(PLIST, ".."), { recursive: true });
    writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(SELF)}</string><string>run</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict><key>ProcessType</key><string>Background</string></dict></plist>\n`);
    const place = `gui/${userInfo().uid}`; quiet(() => shell("launchctl", "bootout", `${place}/${LABEL}`)); shell("launchctl", "bootstrap", place, PLIST);
    return "It runs in the background and starts by itself with your Mac.";
  }
  spawn(process.execPath, [SELF, "run"], { detached: true, stdio: "ignore" }).unref();
  return `It runs now. After a restart of the computer, start it again with: "${process.execPath}" "${SELF}" run`;
}
/** The key goes first, so nothing more is sent even when a later step fails. */
function remove() {
  const config = load(); if (config) save({ id: config.id });
  if (existsSync(UNIT)) { rmSync(UNIT); quiet(() => shell("systemctl", "--user", "disable", "koup-helper")); quiet(() => rmSync(join(UNIT, "../default.target.wants/koup-helper.service"), { force: true })); quiet(() => shell("systemctl", "--user", "daemon-reload")); quiet(() => shell("systemctl", "--user", "stop", "--no-block", "koup-helper")); }
  if (existsSync(PLIST)) { rmSync(PLIST); quiet(() => shell("launchctl", "bootout", `gui/${userInfo().uid}/${LABEL}`)); }
}

async function main([what, address, code]) {
  if (what === "connect" && address && code) {
    const old = load(), url = new URL(address).origin, id = old?.id ?? randomUUID(), same = old?.url === url ? old.token : undefined;
    const made = await call({ url }, "connect", { code, machine: id, name: hostname().replace(/\.(local|lan|home)$/, "") || "My computer", have: same });
    save({ id, url, token: made.token, ...(process.env.CLAUDE_CONFIG_DIR ? { claude: [resolve(process.env.CLAUDE_CONFIG_DIR)] } : old?.claude ? { claude: old.claude } : {}), ...(process.env.CODEX_HOME ? { codex: resolve(process.env.CODEX_HOME) } : old?.codex ? { codex: old.codex } : {}) });
    console.log(`Connected: ${made.kinds.map((kind) => kind === "claude" ? "Claude Code" : "Codex").join(" and ")} on this computer to ${url}.`);
    if (!process.env.KOUP_HELPER_NO_SERVICE) console.log(install());
    console.log(`To stop: press Disconnect in Koup, or run "${process.execPath}" "${SELF}" remove`);
  } else if (what === "run") {
    const config = load(); if (!config?.token) return console.log("This computer is not connected.");
    try { await run(config); } catch (error) { if (!(error instanceof Gone)) throw error; console.log(error.message); remove(); }
    process.exit(0);
  } else if (what === "remove") { remove(); console.log("Removed. Nothing is sent any more. What Koup saved is still there until you delete it in Koup."); }
  else if (what === "status") { const config = load(); console.log(config?.token ? `Connected to ${config.url}.` : "Not connected."); }
  else { console.log("Use: connect <address> <code>, run, status or remove"); process.exitCode = 1; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(quiet(() => realpathSync(process.argv[1]), process.argv[1])).href) main(process.argv.slice(2)).catch((error) => { console.error(`This did not work: ${error.message}`); process.exit(1); });
