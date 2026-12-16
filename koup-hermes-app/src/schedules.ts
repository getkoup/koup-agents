import { DEFAULT_MODEL } from "./models.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { findArtifacts, settleChat, withoutMarks } from "./artifacts.ts";
import { all, one, run, type User } from "./db.ts";
import { hermes, profileDir } from "./hermes.ts";
import { liveRuns, publish } from "./live.ts";
import { addNote } from "./proxy.ts";
import { getChat, newChat } from "./runs.ts";

export type Job = { id: string; name: string; prompt: string; schedule_display: string; enabled: boolean; next_run_at: string | null; last_run_at: string | null; last_status: string | null };
export async function listJobs(user: User) {
  const { jobs } = await hermes<{ jobs: Job[] }>(user, "/api/jobs?include_disabled=true");
  return jobs.map((job) => ({
    id: job.id, name: job.name, prompt: job.prompt, when: job.schedule_display, on: job.enabled, next: job.next_run_at, last: job.last_run_at, lastStatus: job.last_status,
    chatId: one<{ chat_id: string | null }>("SELECT chat_id FROM schedules WHERE job_id = ? AND user_id = ?", job.id, user.id)?.chat_id ?? null,
  }));
}

/** Reads the result out of the file Hermes writes for each scheduled run. */
export function parseOutput(body: string) {
  const name = body.match(/^# Cron Job: (.+?)(?: \(FAILED\))?$/m)?.[1]?.trim() ?? "Schedule";
  const count = [...body.matchAll(/^\*\*Response Characters:\*\* (\d+)$/gm)].at(-1);
  if (count) {
    const after = body.slice(count.index! + count[0].length).replace(/^\s*## Response\s*\n/, "");
    return { name, text: after.trim(), failed: false };
  }
  const error = body.match(/\n## Error\s*\n([\s\S]*)$/);
  return { name, text: (error?.[1] ?? "").replace(/```/g, "").trim().slice(0, 600), failed: true };
}

function deliver(user: User) {
  const root = join(profileDir(user), "cron/output");
  if (!existsSync(root)) return;
  for (const jobId of readdirSync(root)) {
    const folder = join(root, jobId);
    if (!statSync(folder).isDirectory()) continue;
    for (const file of readdirSync(folder).filter((name) => name.endsWith(".md"))) {
      const source = `${user.id}/${jobId}/${file}`;
      if (one("SELECT 1 AS found FROM delivered WHERE source = ?", source)) continue;
      const path = join(folder, file), at = statSync(path).mtimeMs;
      // Too old to be news, or still being written.
      if (at < user.created_at || Date.now() - at > 7 * 86_400_000 || Date.now() - at < 1500) continue;
      const link = one<{ chat_id: string | null; name: string }>("SELECT chat_id, name FROM schedules WHERE job_id = ? AND user_id = ?", jobId, user.id);
      // A very quick schedule can finish before the chat that made it has.
      if (!link && [...liveRuns.values()].some((item) => item.userId === user.id)) continue;
      const result = parseOutput(readFileSync(path, "utf8"));
      if (result.text === "[SILENT]") { run("INSERT OR IGNORE INTO delivered (source) VALUES (?)", source); continue; }
      let chat = link?.chat_id ? getChat(link.chat_id) : null;
      if (!chat) {
        chat = newChat(user, result.name, DEFAULT_MODEL, "medium");
        run("INSERT INTO schedules (job_id, user_id, chat_id, name) VALUES (?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET chat_id = excluded.chat_id", jobId, user.id, chat.id, result.name);
      }
      const artifacts = findArtifacts(result.text);
      settleChat(user, chat.id, artifacts);
      result.text = withoutMarks(result.text);
      const added = addNote(chat.id, "schedule", { name: result.name, text: result.text, failed: result.failed, artifacts },
        `Your schedule "${result.name}" ran at ${new Date(at).toISOString()} and posted this in the chat:\n${result.failed ? `It failed. ${result.text}` : result.text}`.slice(0, 20_000), source, Math.round(at));
      // Kept apart from the chat, so deleting the chat does not bring old results back.
      run("INSERT OR IGNORE INTO delivered (source) VALUES (?)", source);
      if (added) {
        run("UPDATE chats SET unread = 1, updated_at = ? WHERE id = ?", Date.now(), chat.id);
        publish(user.id, { type: "chats" });
      }
    }
  }
}

export function startScheduleDelivery() {
  setInterval(() => {
    for (const user of all<User>("SELECT * FROM users")) {
      try { deliver(user); } catch (error) { console.error(`schedules for ${user.profile}: ${(error as Error).message}`); }
    }
  }, 5000);
}
