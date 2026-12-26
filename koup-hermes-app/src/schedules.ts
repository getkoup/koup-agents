import { DEFAULT_MODEL } from "./models.ts";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { scheduleEnded, solvedJob } from "./care.ts";
import { findArtifacts, settleChat, withoutMarks } from "./artifacts.ts";
import { config } from "./config.ts";
import { all, one, run, type User } from "./db.ts";
import { keepPictures } from "./files.ts";
import { withPictures } from "./files-in.ts";
import { hermes, profileDir } from "./hermes.ts";
import { liveRuns, publish } from "./live.ts";
import { addNote } from "./proxy.ts";
import { getChat, newChat, previewOf } from "./runs.ts";

export type Job = { id: string; name: string; prompt: string; schedule_display: string; enabled: boolean; next_run_at: string | null; last_run_at: string | null; last_status: string | null; schedule?: { kind?: string; expr?: string; minutes?: number }; created_at?: string };
// Whether a number fits one part of a cron rule, such as "9-18", "1,3" or a step.
export const fits = (part: string, value: number, top: number, low = 0) => part.split(",").some((item) => {
  const [range = "", step] = item.split("/"), [from, to] = range === "*" ? [low, top] : range.split("-").map(Number);
  return value >= from! && value <= (to ?? (step ? top : from!)) && (value - from!) % Number(step ?? 1) === 0;
});
/** The moments of today at which a schedule runs. Empty when Koup does not understand its rule. */
export function today(job: Pick<Job, "schedule" | "next_run_at" | "created_at">, now = Date.now()) {
  const offset = new Date(new Date(now).toLocaleString("en-US", { timeZone: config.timezone })).getTime() - new Date(new Date(now).toLocaleString("en-US", { timeZone: "UTC" })).getTime();
  const day = 86_400_000, start = Math.floor((now + offset) / day) * day - offset, found: number[] = [], next = job.next_run_at ? Date.parse(job.next_run_at) : NaN, { kind, expr = "", minutes = 0 } = job.schedule ?? {};
  if (kind === "interval" && minutes > 0 && next) {
    const step = minutes * 60_000;
    for (let at = next - Math.floor((next - start) / step) * step; at < start + day; at += step) if (at >= start) found.push(at);
  } else if (kind === "cron" && /^[\d*,/-]+( [\d*,/-]+){4}$/.test(expr)) {
    const [minute, hour, date, month, week] = expr.split(" ") as [string, string, string, string, string], local = new Date(start + offset), weekday = local.getUTCDay();
    const inWeek = fits(week, weekday, 7) || (weekday === 0 && fits(week, 7, 7)), inMonth = fits(date, local.getUTCDate(), 31, 1);
    // Cron runs when either day rule fits, if both are given.
    if (fits(month, local.getUTCMonth() + 1, 12, 1) && (date !== "*" && week !== "*" ? inWeek || inMonth : inWeek && inMonth))
      for (let i = 0; i < 1440; i++) if (fits(hour, Math.floor(i / 60), 23) && fits(minute, i % 60, 59)) found.push(start + i * 60_000);
  } else if (next >= start && next < start + day) found.push(next);
  const made = job.created_at ? Date.parse(job.created_at) : 0;
  return found.filter((at) => at >= made);
}
export async function listJobs(user: User) {
  const { jobs } = await hermes<{ jobs: Job[] }>(user, "/api/jobs?include_disabled=true");
  return jobs.map((job) => ({
    id: job.id, name: job.name, prompt: job.prompt, when: job.schedule_display, on: job.enabled, next: job.next_run_at, last: job.last_run_at, lastStatus: job.last_status, today: today(job),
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
  // People need the reason, not the lines of Python before it.
  const reason = (error?.[1] ?? "").replace(/```/g, "").replace(/^\s*Traceback \(most recent call last\):\n(?:[ \t].*\n|\n)+(?:[\w.]+: (?=\S))?/, "");
  return { name, text: reason.trim().slice(0, 600), failed: true };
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
      if (result.text === "[SILENT]") { solvedJob(user, jobId); run("INSERT OR IGNORE INTO delivered (source) VALUES (?)", source); continue; }
      let chat = link?.chat_id ? getChat(link.chat_id) : null;
      if (!chat) {
        chat = newChat(user, result.name, DEFAULT_MODEL, "medium");
        run("INSERT INTO schedules (job_id, user_id, chat_id, name) VALUES (?, ?, ?, ?) ON CONFLICT(job_id) DO UPDATE SET chat_id = excluded.chat_id", jobId, user.id, chat.id, result.name);
      }
      const told = result.failed ? result.text : "";
      const artifacts = findArtifacts(result.text);
      settleChat(user, chat.id, artifacts);
      keepPictures(user);
      result.text = withPictures(withoutMarks(result.text));
      const added = addNote(chat.id, "schedule", { name: result.name, text: result.text, failed: result.failed, artifacts },
        `Your schedule "${result.name}" ran at ${new Date(at).toISOString()} and posted this in the chat:\n${result.failed ? `It failed. ${result.text}` : result.text}`.slice(0, 20_000), source, Math.round(at));
      // Kept apart from the chat, so deleting the chat does not bring old results back.
      run("INSERT OR IGNORE INTO delivered (source) VALUES (?)", source);
      if (added) {
        run("UPDATE chats SET unread = 1, updated_at = ?, preview = COALESCE(NULLIF(?, ''), preview) WHERE id = ?", Date.now(), previewOf(result.text), chat.id);
        publish(user.id, { type: "chats" });
        scheduleEnded(user, { id: jobId, name: result.name }, chat, at, result.failed, told);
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
