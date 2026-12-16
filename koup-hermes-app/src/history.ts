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
