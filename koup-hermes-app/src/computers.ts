import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { all, audit, db, newId, one, run, type User } from "./db.ts";
import { publish } from "./live.ts";

/**
 * Claude Code and Codex on a person's own computer. A small helper there (helper/koup-helper.mjs) sends the list of sessions and what happens in them.
 * The helper always calls Koup, never the other way around, because Koup cannot reach a laptop. Everything here belongs to one person: nobody else sees it, not even the owner.
 */
export const KINDS = ["claude", "codex"] as const;
export type Kind = typeof KINDS[number];
type Computer = { id: string; user_id: string; machine: string; name: string; token_hash: string | null; kinds: string; save: number; save_from: number; seen_at: number };
type Session = { id: string; computer_id: string; user_id: string; kind: Kind; ref: string; title: string; folder: string; state: "work" | "open" | "past"; at: number; pos: number; n: number; hidden: number };
export type CodeItem = { n: number; k: "you" | "says" | "did" | "out" | "note"; id?: string; text: string; more?: string; bad?: boolean; at: number };
class Refused extends Error { constructor(message: string, readonly status = 400) { super(message); } }

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const CODE_TIME = 10 * 60_000, ONLINE = 60_000, WATCHED = 60_000, WAIT = 25_000, KEPT = 10 * 60_000;
export const HELPER = join(import.meta.dir, "../helper/koup-helper.mjs");

/** When each computer was last heard. */
const heard = new Map<string, number>();
const online = (computer: Computer) => Boolean(computer.token_hash) && Date.now() - (heard.get(computer.id) ?? 0) < ONLINE;
/** Sessions someone has open here, and since when. Their computer sends them also when they are old or nothing is saved. */
const watched = new Map<string, number>();
/** What is shown while saving is off. It is only in memory and goes away soon after the last look. */
const shown = new Map<string, { pos: number; n: number; items: CodeItem[] }>();
/** Changes when something the computer sent already is not here any more, so its helper asks again how far each session is. */
let stamp = newId();
/** Helpers that wait for something to do. */
const waiting = new Map<string, Set<() => void>>();
const wakeUp = (computerId: string) => waiting.get(computerId)?.forEach((go) => go());

const timers = new Map<string, Timer>();
/** The list changes often while something works, so the tabs hear it at most once a second. */
const listChanged = (userId: string) => { if (!timers.has(userId)) timers.set(userId, setTimeout(() => { timers.delete(userId); publish(userId, { type: "sessions" }); }, 700)); };

const kindsOf = (computer: Computer) => JSON.parse(computer.kinds) as Kind[];
const mine = (user: User, id: string) => { const found = one<Computer>("SELECT * FROM computers WHERE id = ? AND user_id = ?", id, user.id); if (!found) throw new Refused("Not found.", 404); return found; };
const session = (user: User, id: string) => { const found = one<Session>("SELECT * FROM code_sessions WHERE id = ? AND user_id = ? AND hidden = 0", id, user.id); if (!found) throw new Refused("This session is not here any more.", 404); return found; };
const isWatched = (id: string) => Date.now() - (watched.get(id) ?? 0) < WATCHED;

// ---------- for the person ----------
export function newCode(user: User, kind: Kind, old: boolean) {
  run("DELETE FROM connect_codes WHERE expires_at < ? OR (user_id = ? AND kind = ?)", Date.now(), user.id, kind);
  const code = randomBytes(15).toString("base64url"), ends = Date.now() + CODE_TIME;
  run("INSERT INTO connect_codes (code_hash, user_id, kind, old, expires_at) VALUES (?, ?, ?, ?, ?)", hash(code), user.id, kind, old ? 1 : 0, ends);
  return { code, ends };
}
export function computersOf(user: User) {
  return all<Computer>("SELECT * FROM computers WHERE user_id = ? ORDER BY created_at", user.id).map((computer) => ({ id: computer.id, name: computer.name, kinds: computer.token_hash ? kindsOf(computer) : [], online: online(computer), seen: Math.max(computer.seen_at, heard.get(computer.id) ?? 0), save: Boolean(computer.save), old: computer.save_from === 0,
    saved: one<{ many: number }>("SELECT COUNT(*) AS many FROM code_sessions WHERE computer_id = ? AND n > 0", computer.id)!.many }));
}
const row = (found: Session, on: boolean) => ({ id: found.id, kind: found.kind, title: found.title, folder: found.folder, state: on ? found.state : "past" as const, at: found.at, saved: found.n > 0 });
const live = (user: User) => new Set(all<Computer>("SELECT * FROM computers WHERE user_id = ?", user.id).filter(online).flatMap((computer) => kindsOf(computer).map((kind) => `${computer.id} ${kind}`)));
/** Running sessions first, then the past ones, the newest on top. */
export function sessionsOf(user: User, { find = "", many = 60 } = {}) {
  const on = live(user), word = `%${find.trim().replace(/[\\%_]/g, "\\$&")}%`, isOn = (found: Session) => on.has(`${found.computer_id} ${found.kind}`);
  const running = all<Session>("SELECT * FROM code_sessions WHERE user_id = ? AND hidden = 0 AND state <> 'past' ORDER BY at DESC", user.id).filter(isOn), ids = new Set(running.map((found) => found.id));
  const past = all<Session>("SELECT * FROM code_sessions WHERE user_id = ? AND hidden = 0 AND (title LIKE ? ESCAPE '\\' OR folder LIKE ? ESCAPE '\\') ORDER BY at DESC LIMIT ?", user.id, word, word, many + 1 + running.length).filter((found) => !ids.has(found.id));
  const fits = (found: Session) => `${found.title} ${found.folder}`.toLowerCase().includes(find.trim().toLowerCase());
  return { connected: Boolean(one("SELECT 1 AS yes FROM computers WHERE user_id = ? AND token_hash IS NOT NULL", user.id)), running: running.filter(fits).map((found) => row(found, true)), past: past.slice(0, many).map((found) => row(found, false)), more: past.length > many };
}

const PAGE = 300;
/** The newest lines of a session, those `after` one that is known already, or those `before` it. Looking at it also asks the computer for the rest. */
export function openSession(user: User, id: string, { after, before }: { after?: number; before?: number } = {}) {
  const found = session(user, id), computer = mine(user, found.computer_id), on = online(computer) && kindsOf(computer).includes(found.kind), fresh = !isWatched(id);
  watched.set(id, Date.now()); if (fresh) wakeUp(computer.id);
  const kept = all<{ n: number; data: string }>(after !== undefined ? "SELECT * FROM code_items WHERE session_id = ? AND n > ? ORDER BY n LIMIT ?" : "SELECT * FROM code_items WHERE session_id = ? AND n < ? ORDER BY n DESC LIMIT ?", id, after ?? before ?? Number.MAX_SAFE_INTEGER, after !== undefined ? 2000 : PAGE).map((item) => ({ ...JSON.parse(item.data), n: item.n }) as CodeItem).sort((a, b) => a.n - b.n);
  const memory = shown.get(id)?.items.filter((item) => after !== undefined ? item.n > after : item.n < (before ?? Number.MAX_SAFE_INTEGER)) ?? [], items = [...kept, ...memory];
  const some = after !== undefined ? items : items.slice(-PAGE);
  return { ...row(found, on), computer: computer.name, online: on, saving: Boolean(computer.save), total: Math.max(found.n, shown.get(id)?.n ?? 0), items: some };
}
export function deleteSession(user: User, id: string) {
  const found = session(user, id);
  db.transaction(() => { run("DELETE FROM code_items WHERE session_id = ?", found.id); run("UPDATE code_sessions SET hidden = 1, n = 0, pos = 0, title = '', folder = '' WHERE id = ?", found.id); })();
  watched.delete(id); shown.delete(id); listChanged(user.id);
}
export function setComputer(user: User, id: string, change: { save?: boolean; old?: boolean }) {
  const computer = mine(user, id);
  // Turned on again, it saves from now on. What happened in between comes only when someone opens it.
  if (change.save !== undefined && change.save !== Boolean(computer.save)) run("UPDATE computers SET save = ?, save_from = CASE WHEN ? THEN ? ELSE save_from END WHERE id = ?", change.save ? 1 : 0, change.save ? 1 : 0, Date.now(), id);
  if (change.old) run("UPDATE computers SET save = 1, save_from = 0 WHERE id = ?", id);
  shown.clear(); stamp = newId(); wakeUp(id); listChanged(user.id);
}
/** Deletes what Koup saved. The sessions on the computer stay, and their names stay in the list while it is connected. */
export function deleteSaved(user: User, id: string) {
  const computer = mine(user, id);
  db.transaction(() => {
    run("DELETE FROM code_items WHERE session_id IN (SELECT id FROM code_sessions WHERE computer_id = ?)", id);
    run("UPDATE code_sessions SET n = 0, pos = 0 WHERE computer_id = ?", id);
    run("UPDATE computers SET save_from = ? WHERE id = ?", Date.now(), id);
    tidy(computer);
  })();
  for (const found of all<{ id: string }>("SELECT id FROM code_sessions WHERE computer_id = ?", id)) { watched.delete(found.id); shown.delete(found.id); }
  audit(user.id, "computer_emptied", { computer: computer.name }); stamp = newId(); wakeUp(id); listChanged(user.id);
}
/** Without a connection only what was saved is left, and without that nothing. */
function tidy(old: Computer) {
  const computer = one<Computer>("SELECT * FROM computers WHERE id = ?", old.id)!, kinds = computer.token_hash ? kindsOf(computer) : [];
  for (const kind of KINDS) if (!kinds.includes(kind)) { run("DELETE FROM code_sessions WHERE computer_id = ? AND kind = ? AND n = 0 AND hidden = 0", computer.id, kind); run("UPDATE code_sessions SET state = 'past' WHERE computer_id = ? AND kind = ?", computer.id, kind); }
  if (!kinds.length && !one("SELECT 1 AS yes FROM code_sessions WHERE computer_id = ? AND hidden = 0", computer.id)) run("DELETE FROM computers WHERE id = ?", computer.id);
}
export function disconnectComputer(user: User, id: string, kind: Kind) {
  const computer = mine(user, id), kinds = kindsOf(computer).filter((one) => one !== kind);
  db.transaction(() => { run("UPDATE computers SET kinds = ?, token_hash = CASE WHEN ? THEN token_hash END WHERE id = ?", JSON.stringify(kinds), kinds.length ? 1 : 0, id); tidy(computer); })();
  audit(user.id, "computer_disconnected", { computer: computer.name, kind }); wakeUp(id); listChanged(user.id);
}

// ---------- for the helper ----------
const connectShape = z.object({ code: z.string().min(10).max(100), machine: z.string().min(8).max(100), name: z.string().trim().min(1).max(100), have: z.string().max(200).optional() });
/** A one-time code from the person becomes a key that only this computer has. */
function connectComputer(body: z.infer<typeof connectShape>) {
  return db.transaction(() => {
    const code = one<{ user_id: string; kind: Kind; old: number }>("DELETE FROM connect_codes WHERE code_hash = ? AND expires_at > ? RETURNING *", hash(body.code), Date.now());
    const user = code && one<User>("SELECT * FROM users WHERE id = ? AND active = 1", code.user_id);
    if (!code || !user) throw new Refused("This code does not work any more. Make a new one in Koup.", 403);
    const old = one<Computer>("SELECT * FROM computers WHERE user_id = ? AND machine = ?", user.id, body.machine), again = Boolean(old?.token_hash && body.have && hash(body.have) === old.token_hash), token = again ? body.have! : randomBytes(32).toString("base64url");
    const kinds = KINDS.filter((kind) => kind === code.kind || (old?.token_hash && kindsOf(old).includes(kind))), id = old?.id ?? newId(), now = Date.now();
    if (!old) run("INSERT INTO computers (id, user_id, machine, name, token_hash, kinds, save_from, seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, user.id, body.machine, body.name, hash(token), JSON.stringify(kinds), code.old ? 0 : now, now, now);
    else run("UPDATE computers SET name = ?, token_hash = ?, kinds = ?, save = MAX(save, ?), save_from = CASE WHEN ? THEN 0 WHEN token_hash IS NULL THEN ? ELSE save_from END, seen_at = ? WHERE id = ?", body.name, hash(token), JSON.stringify(kinds), code.old, code.old, now, now, id);
    audit(user.id, "computer_connected", { computer: body.name, kind: code.kind }); heard.set(id, now); wakeUp(id); listChanged(user.id);
    return { token, kinds };
  })();
}
const orders = (computer: Computer) => ({ stamp, auto: computer.save ? computer.save_from : null, kinds: kindsOf(computer), want: all<Session>("SELECT * FROM code_sessions WHERE computer_id = ? AND hidden = 0", computer.id).filter((found) => isWatched(found.id)).map((found) => `${found.kind}:${found.ref}`).sort() });

const kindShape = z.enum(KINDS), refShape = z.string().min(1).max(200), timeShape = z.number().int().min(0).max(1e14);
const listShape = z.object({ rows: z.array(z.object({ kind: kindShape, ref: refShape, title: z.string().max(200), folder: z.string().max(300), state: z.enum(["work", "open", "past"]), at: timeShape })).max(500), there: z.array(z.string().max(220)).max(100_000).optional() });
function takeList(computer: Computer, body: z.infer<typeof listShape>) {
  const kinds = kindsOf(computer);
  db.transaction(() => {
    for (const item of body.rows) if (kinds.includes(item.kind)) run(`INSERT INTO code_sessions (id, computer_id, user_id, kind, ref, title, folder, state, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
      ON CONFLICT (computer_id, kind, ref) DO UPDATE SET title = ?6, folder = ?7, state = ?8, at = ?9 WHERE hidden = 0`, newId(), computer.id, computer.user_id, item.kind, item.ref, item.title || "Session", item.folder, item.state, item.at);
    if (body.there) {
      const there = new Set(body.there);
      for (const found of all<Session>("SELECT * FROM code_sessions WHERE computer_id = ? AND hidden = 0", computer.id)) if (!there.has(`${found.kind}:${found.ref}`)) if (found.n) run("UPDATE code_sessions SET state = 'past' WHERE id = ?", found.id); else run("DELETE FROM code_sessions WHERE id = ?", found.id);
    }
  })();
  if (body.rows.length || body.there) listChanged(computer.user_id);
}
const partShape = z.object({ kind: kindShape, ref: refShape, from: z.number().int().min(-1), to: z.number().int().min(-1), reset: z.boolean().optional(),
  items: z.array(z.object({ k: z.enum(["you", "says", "did", "out", "note"]), id: z.string().max(200).optional(), text: z.string().max(30_000), more: z.string().max(5000).optional(), bad: z.boolean().optional(), at: timeShape })).max(5000) });
/** The next piece of a session. It counts only when it starts where the last one ended, so nothing is there twice and nothing is missing. */
function takePart(computer: Computer, body: z.infer<typeof partShape>) {
  const found = one<Session>("SELECT * FROM code_sessions WHERE computer_id = ? AND kind = ? AND ref = ? AND hidden = 0", computer.id, body.kind, body.ref);
  if (!found || !kindsOf(computer).includes(body.kind)) return { take: false, pos: 0 };
  const looks = isWatched(found.id);
  if (computer.save ? !looks && found.at <= computer.save_from : !looks) return { take: false, pos: 0 };
  // While saving is off it goes on in memory, behind what was saved before.
  const memory = computer.save ? null : shown.get(found.id) ?? { pos: found.pos, n: found.n, items: [] }, now = memory ?? found;
  if (memory) shown.set(found.id, memory);
  if (body.from < 0) return { take: true, pos: now.pos };
  if (body.reset ? now.pos <= body.to : body.from !== now.pos) return { take: true, pos: now.pos };
  // The file became shorter, so it is another one now and is read from the start.
  if (body.reset) { run("DELETE FROM code_items WHERE session_id = ?", found.id); run("UPDATE code_sessions SET n = 0, pos = 0 WHERE id = ?", found.id); if (memory) memory.items = []; }
  let { n } = body.reset ? { n: 0 } : now;
  if (memory) { for (const item of body.items) memory.items.push({ ...item, n: ++n }); memory.n = n; memory.pos = body.to; }
  else db.transaction(() => { for (const item of body.items) run("INSERT INTO code_items (session_id, n, data) VALUES (?, ?, ?)", found.id, ++n, JSON.stringify(item)); run("UPDATE code_sessions SET n = ?, pos = ? WHERE id = ?", n, body.to, found.id); })();
  if (looks && (body.items.length || body.reset)) publish(computer.user_id, { type: "session", id: found.id, ...(body.reset ? { reset: true } : {}) });
  return { take: true, pos: body.to };
}

const answer = (data: unknown, status = 200) => Response.json(data, { status });
const MOST = 40 * 1024 * 1024;
/** Everything the helper asks. It has a key of its own instead of a login. */
export async function handleComputer(req: Request, what: string) {
  try {
    if (Number(req.headers.get("content-length") ?? 0) > MOST) throw new Refused("Too much at once.", 413);
    const body = await req.json().catch(() => null);
    if (what === "connect") return answer(connectComputer(connectShape.parse(body)));
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1], me = () => token ? one<Computer>("SELECT computers.* FROM computers JOIN users ON users.id = user_id WHERE token_hash = ? AND users.active = 1", hash(token)) : null;
    let computer = me();
    if (!computer) {
      // Someone who is turned off for now keeps the connection. Only a key nobody knows any more tells the helper to remove itself.
      if (token && one("SELECT 1 AS yes FROM computers WHERE token_hash = ?", hash(token))) throw new Refused("This account is turned off.", 403);
      return answer({ gone: true, error: "This computer is not connected any more." }, 410);
    }
    const was = online(computer), now = Date.now(); heard.set(computer.id, now);
    if (now - computer.seen_at > 60_000) run("UPDATE computers SET seen_at = ? WHERE id = ?", now, computer.id);
    if (!was) listChanged(computer.user_id);
    if (what === "list") { takeList(computer, listShape.parse(body)); return answer(orders(computer)); }
    if (what === "part") return answer({ ...takePart(computer, partShape.parse(body)), ...orders(computer) });
    if (what !== "next") return answer({ error: "Not found" }, 404);
    const same = (now: ReturnType<typeof orders>) => body?.have?.stamp === now.stamp && body.have.auto === now.auto && String(body.have.kinds) === String(now.kinds) && String(body.have.want) === String(now.want), id = computer.id;
    if (same(orders(computer))) {
      await new Promise<void>((done) => {
        const set = waiting.get(id) ?? new Set(), end = () => { clearTimeout(timer); set.delete(end); if (!set.size) waiting.delete(id); done(); }, timer = setTimeout(end, WAIT);
        waiting.set(id, set.add(end)); req.signal.addEventListener("abort", end);
      });
      computer = me(); if (!computer) return answer({ gone: true, error: "This computer is not connected any more." }, 410);
      if (!req.signal.aborted) heard.set(id, Date.now());
    }
    return answer(orders(computer));
  } catch (error) {
    if (error instanceof Refused) return answer({ error: error.message }, error.status);
    if (error instanceof z.ZodError) return answer({ error: `Koup did not understand this: ${error.issues[0]?.path.join(".")} ${error.issues[0]?.message}` }, 400);
    console.error(error); return answer({ error: "Something went wrong in Koup." }, 500);
  }
}
export { Refused };

/** Tells the tabs when a computer went away, and forgets what nobody looks at any more. */
export function watchComputers() {
  const on = new Set<string>();
  setInterval(() => {
    for (const computer of all<Computer>("SELECT * FROM computers WHERE token_hash IS NOT NULL")) { const now = online(computer); if (now) on.add(computer.id); else if (on.delete(computer.id)) listChanged(computer.user_id); }
    for (const [id, at] of watched) if (Date.now() - at > KEPT) { watched.delete(id); if (shown.delete(id)) stamp = newId(); }
  }, 10_000);
}
