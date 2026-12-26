import { chatGptToken } from "./chatgpt.ts";
import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getBot } from "./bots.ts";
import { config } from "./config.ts";
import { all, db, one, run, type User } from "./db.ts";
import { profileDir } from "./hermes.ts";
import type { ChangeRow } from "./shares.ts";

const DAY = 86_400_000;
export const dayOf = (at: number) => new Date(at).toLocaleDateString("en-CA", { timeZone: config.timezone });
const KIND: Record<string, string> = { api_server: "chat", cron: "schedule", subagent: "helper" };
type Session = { id: string; source: string; model: string | null; input: number; output: number; cached: number; calls: number; at: number };

/** Copies what Hermes counted into Koup's own list. Only what is new since the last look is added, on the day it happened. */
export function count(user: User) {
  const file = join(profileDir(user), "state.db");
  if (!existsSync(file)) return;
  const hermes = new Database(file, { readonly: true });
  let sessions: Session[];
  try {
    hermes.exec("PRAGMA busy_timeout = 1000");
    if (!(hermes.query("PRAGMA table_info(sessions)").all() as { name: string }[]).some((column) => column.name === "input_tokens")) return;
    sessions = hermes.query("SELECT id, source, model, COALESCE(input_tokens, 0) AS input, COALESCE(output_tokens, 0) AS output, COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0) AS cached, COALESCE(api_call_count, 0) AS calls, COALESCE(last_activity_at, ended_at, started_at) * 1000 AS at FROM sessions").all() as Session[];
  } finally { hermes.close(); }
  const known = new Map(all<Session>("SELECT session_id AS id, SUM(input) AS input, SUM(output) AS output, SUM(cached) AS cached, SUM(calls) AS calls FROM token_days WHERE user_id = ? GROUP BY session_id", user.id).map((row) => [row.id, row]));
  db.transaction(() => {
    for (const now of sessions) {
      const old = known.get(now.id), more = (key: "input" | "output" | "cached" | "calls") => Math.max(0, now[key] - (old?.[key] ?? 0)), add = [more("input"), more("output"), more("cached"), more("calls")] as const;
      if (!add.some(Boolean)) continue;
      run("INSERT INTO token_days (day, user_id, session_id, kind, model, input, output, cached, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET input = input + excluded.input, output = output + excluded.output, cached = cached + excluded.cached, calls = calls + excluded.calls",
        dayOf(now.at), user.id, now.id, KIND[now.source] ?? "other", now.model ?? "unknown", ...add);
    }
  })();
}
function countAll() { for (const user of all<User>("SELECT * FROM users")) try { count(user); } catch (error) { console.warn(`tokens of ${user.profile}: ${(error as Error).message}`); } }
export function startCounting() { countAll(); setInterval(countAll, 300_000); }

/** Accounts made for load tests, such as "Test 07". They would hide the real numbers. */
const isTest = (name: string) => /^test \d+$/i.test(name);
const since = (days: number) => Date.now() - (Math.min(Math.max(1, Math.round(days)), 365) - 1) * DAY;

/** Tokens by person, agent, chat, kind, model and day. "used" is what was new; "cached" was only read again. Admins get no chats, because the titles are private. */
export function tokenUse(days: number, withChats: boolean, only?: User) {
  if (only) try { count(only); } catch (error) { console.warn(`tokens of ${only.profile}: ${(error as Error).message}`); } else countAll();
  const from = dayOf(since(days)), users = new Map(all<User>("SELECT * FROM users").map((user) => [user.id, user])), gone = new Map(all<{ id: string; name: string }>("SELECT * FROM gone").map((row) => [row.id, row.name])), titles = new Map(all<{ id: string; title: string }>("SELECT id, title FROM chats").map((chat) => [chat.id, chat.title]));
  const rows = all<{ day: string; user_id: string; session_id: string; kind: string; model: string; input: number; output: number; cached: number; calls: number }>("SELECT * FROM token_days WHERE day >= ?1 AND (?2 = '' OR user_id = ?2)", from, only?.id ?? "");
  const who = new Map<string, any>(), chats = new Map<string, any>();
  const daily = new Map<string, { day: string; id: string; used: number; cached: number; kinds: Record<string, number>; models: Record<string, number> }>();
  for (const row of rows) {
    const user = users.get(row.user_id), id = row.user_id, used = row.input + row.output;
    const person = who.get(id) ?? { id, name: user?.name ?? (gone.has(id) ? `${gone.get(id)} (deleted)` : "Removed"), agent: Boolean(user && getBot(id)), test: isTest(user?.name ?? gone.get(id) ?? ""), used: 0, cached: 0, output: 0, calls: 0 };
    person.used += used; person.cached += row.cached; person.output += row.output; person.calls += row.calls; who.set(id, person);
    const session = `${id} ${row.session_id}`, chat = chats.get(session) ?? { id: row.session_id, who: id, title: titles.get(row.session_id) ?? (row.kind === "chat" ? "Deleted chat" : row.kind === "schedule" ? "Scheduled run" : row.kind === "helper" ? "Helper agent" : "Other"), kind: row.kind, used: 0, cached: 0, last: row.day };
    chat.used += used; chat.cached += row.cached; if (row.day > chat.last) chat.last = row.day; chats.set(session, chat);
    const key = `${row.day} ${id}`, day = daily.get(key) ?? { day: row.day, id, used: 0, cached: 0, kinds: {}, models: {} };
    day.used += used; day.cached += row.cached; day.kinds[row.kind] = (day.kinds[row.kind] ?? 0) + used; day.models[row.model] = (day.models[row.model] ?? 0) + used; daily.set(key, day);
  }
  // The largest chats of everyone, so a choice of one person is complete enough to read.
  const perPerson = new Map<string, number>(), top = [...chats.values()].sort((a, b) => b.used - a.used).filter((chat) => { const n = (perPerson.get(chat.who) ?? 0) + 1; perPerson.set(chat.who, n); return n <= 30; });
  return { days: daysFrom(days), who: [...who.values()].sort((a, b) => b.used - a.used), chats: withChats ? top : [], daily: [...daily.values()] };
}
const daysFrom = (days: number) => [...new Set(Array.from({ length: Math.min(Math.max(1, Math.round(days)), 365) }, (_, i) => dayOf(since(days) + i * DAY)))];

/** Every change in an app, the newest first. */
export function uploads(days: number) {
  const start = Date.parse(`${dayOf(since(days))}T00:00:00+05:30`);
  return { days: daysFrom(days), rows: all<ChangeRow>("SELECT * FROM changes WHERE at >= ? ORDER BY at DESC LIMIT 5000", start).map(({ args, ...row }) => ({ ...row, meta: Boolean(row.meta), day: dayOf(row.at), args: JSON.parse(args.length < 20_000 ? args : "null"), open: Boolean(row.chat_id && one("SELECT 1 AS found FROM chats WHERE id = ?", row.chat_id)) })) };
}

export const forgetLimits = () => { limits = null; };
let limits: { at: number; data: unknown } | null = null;
/** Asks ChatGPT itself whether its login works and has room left. False also when nobody can tell. */
export async function chatGptWorks() {
  forgetLimits();
  const { windows, problem } = await chatGptLimits() as { windows: { used: number }[]; problem: string | null };
  return !problem && windows.every((item) => item.used < 100);
}
/** How much of the shared ChatGPT plan is used. It asks the same address as Hermes's own /usage. The login is only read, never renewed. */
export async function chatGptLimits() {
  if (limits && Date.now() - limits.at < 60_000) return limits.data;
  const problem = (text: string) => ({ windows: [], plan: null, problem: text });
  try {
    const token = chatGptToken();
    if (!token) return problem("ChatGPT is not connected.");
    const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")), account = claims["https://api.openai.com/auth"]?.chatgpt_account_id;
    const response = await fetch(process.env.KOUP_CHATGPT_URL ?? "https://chatgpt.com/backend-api/wham/usage", { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "koup", ...(account ? { "ChatGPT-Account-ID": account } : {}) }, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return problem(response.status === 401 ? "The ChatGPT login is no longer valid. Sign in again." : `ChatGPT did not answer properly (${response.status}). Try again later.`);
    const said = await response.json() as any, windows = ["primary_window", "secondary_window"].flatMap((key) => {
      const item = said.rate_limit?.[key];
      return typeof item?.used_percent === "number" ? [{ seconds: Number(item.limit_window_seconds) || (key === "primary_window" ? 18_000 : 604_800), used: item.used_percent, resets: item.reset_at ? Number(item.reset_at) * 1000 : null }] : [];
    });
    const data = { windows, plan: typeof said.plan_type === "string" ? said.plan_type : null, problem: windows.length ? null : "ChatGPT gave no limits for this login.", at: Date.now() };
    limits = { at: Date.now(), data };
    return data;
  } catch (error) { console.warn(`chatgpt limits: ${(error as Error).name}`); return problem("Koup could not ask ChatGPT for its limits."); }
}
