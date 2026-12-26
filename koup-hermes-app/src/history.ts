import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { User } from "./db.ts";
import { hermes, HermesError, profileDir } from "./hermes.ts";

/** A row whose text only the agent reads, which Hermes writes when it shortens a long chat. */
const SHORTENED = /^\s*(?:\[CONTEXT (?:COMPACTION|SUMMARY)|\[PRIOR CONTEXT|Continue from the compressed conversation context above)/;
const json = (value: string | null) => { try { return value ? JSON.parse(value) : undefined; } catch { return undefined; } };

/**
 * Reads a chat straight from the person's Hermes database, so it also opens while Hermes is busy. It never writes there.
 * `sure` is false when Hermes shortened the chat or went on in another session: Hermes's own answer is better then.
 * Gives null when the database is missing or looks different, for example after a Hermes update.
 */
export function readHistory(file: string, chatId: string): { messages: any[]; sure: boolean } | null {
  if (!existsSync(file)) return null;
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    db.exec("PRAGMA busy_timeout = 1000; BEGIN");
    const chat = db.query("SELECT parent_session_id AS parent, end_reason AS ended FROM sessions WHERE id = ?").get(chatId) as { parent: string | null; ended: string | null } | null;
    if (!chat) return { messages: [], sure: true };
    const moved = db.query("SELECT 1 FROM sessions WHERE parent_session_id = ? AND source NOT IN ('subagent', 'cron', 'tool') LIMIT 1").get(chatId);
    const rows = db.query(`SELECT id, role, content, tool_call_id, tool_calls, tool_name, timestamp, finish_reason, display_order AS place, compacted, _compressed_summary AS summary
      FROM messages WHERE session_id = ? AND (active = 1 OR compacted = 1) AND COALESCE(CASE WHEN json_valid(display_metadata) THEN json_extract(display_metadata, '$.model_only') END, 0) = 0
      ORDER BY COALESCE(display_order, id), active DESC, id DESC`).all(chatId) as any[];
    const messages: any[] = [];
    let sure = !chat.parent && !moved && chat.ended !== "compression", place: number | null = null;
    for (const { place: at, compacted, summary, ...row } of rows) {
      if (compacted || summary || at === null) sure = false;
      // Shortening a chat leaves copies of the same message. They share one place.
      if (at !== null && at === place) continue;
      place = at;
      const content = typeof row.content === "string" && row.content.startsWith("\0json:") ? json(row.content.slice(6)) ?? row.content : row.content;
      if (summary || (typeof content === "string" && SHORTENED.test(content))) { sure = false; continue; }
      messages.push({ ...row, content, tool_calls: json(row.tool_calls) });
    }
    return { messages, sure };
  } catch (error) {
    console.warn(`history of ${chatId}: ${(error as Error).message}`);
    return null;
  } finally { db?.close(); }
}

/** Everything that was said in a chat. */
export async function chatMessages(user: User, chatId: string): Promise<any[]> {
  const own = readHistory(join(profileDir(user), "state.db"), chatId);
  if (own?.sure) return own.messages;
  try {
    return (await hermes<{ data: any[] }>(user, `/api/sessions/${chatId}/messages?include_compacted=true&inline_images=false`, own ? { signal: AbortSignal.timeout(4000) } : undefined)).data;
  } catch (error) {
    if (error instanceof HermesError && error.status === 404) return [];
    if (own) return own.messages;
    throw error;
  }
}

const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, item]) => [key, sorted(item)])) : value;
/** The ids of the scheduled jobs that Hermes is running right now. */
function runningJobs(user: User): string[] {
  const file = join(profileDir(user), "cron/executions.db");
  if (!existsSync(file)) return [];
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    db.exec("PRAGMA busy_timeout = 1000");
    return (db.query("SELECT DISTINCT job_id AS id FROM executions WHERE status = 'running'").all() as { id: string }[]).map((row) => row.id);
  } catch (error) {
    console.warn(`running jobs of ${user.profile}: ${(error as Error).message}`);
    return [];
  } finally { db?.close(); }
}

/**
 * The sessions that are inside this call of a Koup tool right now: the call is saved and its answer is not. `sessions` starts with the session itself, then the ones it came from.
 * When Hermes changed the input a little, the only open call of this tool counts too.
 */
export function openCalls(user: User, tool: string, args: unknown): { sessions: string[]; jobs?: string[] }[] {
  const file = join(profileDir(user), "state.db"), wanted = JSON.stringify(sorted(args ?? {}));
  if (!existsSync(file)) return [];
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    db.exec("PRAGMA busy_timeout = 1000");
    const open: { session: string; same: boolean }[] = [];
    for (const row of db.query("SELECT session_id AS session, tool_calls AS calls FROM messages WHERE role = 'assistant' AND tool_calls LIKE '%koup%' AND timestamp > ? ORDER BY id DESC LIMIT 200").all(Date.now() / 1000 - 1800) as { session: string; calls: string }[])
      for (const call of json(row.calls) ?? []) {
        const input = typeof call.function?.arguments === "string" ? json(call.function.arguments) ?? {} : call.function?.arguments ?? {};
        // Hermes can put several calls inside one "tool_call".
        const inner: any[] = call.function?.name === "tool_call" ? Array.isArray(input.calls) ? input.calls : [input] : [{ name: call.function?.name, arguments: input }];
        const mine = inner.filter((item) => item.name === `mcp__koup__${tool}`);
        if (!mine.length || db.query("SELECT 1 FROM messages WHERE session_id = ? AND role = 'tool' AND tool_call_id = ? LIMIT 1").get(row.session, call.id)) continue;
        open.push({ session: row.session, same: mine.some((item) => JSON.stringify(sorted((typeof item.arguments === "string" ? json(item.arguments) : item.arguments) ?? {})) === wanted) });
      }
    const same = open.filter((call) => call.same), chosen = new Set((same.length ? same : open).map((call) => call.session));
    return [...chosen].map((session) => {
      // A helper, and a long chat that Hermes shortened, work in a session of their own.
      const sessions: string[] = [];
      let jobs: string[] | undefined;
      for (let id: string | null = session; id && !sessions.includes(id);) {
        sessions.push(id);
        const now = db!.query("SELECT * FROM sessions WHERE id = ?").get(id) as { parent_session_id?: string; source?: string } | null;
        // The session itself does not say which job it is: Hermes gives it a title only when the run is over.
        if (now?.source === "cron") jobs = runningJobs(user);
        id = now?.parent_session_id ?? null;
      }
      return { sessions, ...(jobs && { jobs }) };
    });
  } catch (error) {
    console.warn(`open calls of ${user.profile}: ${(error as Error).message}`);
    return [];
  } finally { db?.close(); }
}
