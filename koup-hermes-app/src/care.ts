import { getBot, isStaff } from "./bots.ts";
import { config } from "./config.ts";
import { all, one, run, type Chat, type Mcp, type User } from "./db.ts";
import { liveRuns, publish, type LiveRun } from "./live.ts";
import { DEFAULT_MODEL } from "./models.ts";
import { addNote } from "./proxy.ts";
import { cared, getChat, getUser, newChat, openMain, previewOf, sendOrWait } from "./runs.ts";
import { hermes } from "./hermes.ts";
import { chatGptWorks } from "./usage.ts";
import type { Job } from "./schedules.ts";

// How bots look after themselves. Check-ins: Koup wakes a bot from time to time, and it looks after its job without a message.
// Self-check: Koup sees when something of a bot did not work and wakes that bot once to repair it. What a bot cannot repair is told to whoever manages it.

type Care = { user_id: string; /** Minutes. 0 is off. */ every: number; next_at: number | null; last_at: number | null; last: "quiet" | "news" | "failed" | null; chat_id: string | null };
type Trouble = { id: string; user_id: string; text: string; at: number; count: number; told: number };
export const EVERY = [0, 30, 60, 120, 240, 1440] as const;
const MINUTE = 60_000, SILENT = /^\s*\[?(SILENT|NO_REPLY)\]?\s*$/i;
/** What no bot can repair: the ChatGPT login or its limit. */
const OUTSIDE = /usage.?limit|rate.?limit|quota|too many requests|\b(401|402|429)\b|unauthori[sz]ed|token.{0,20}(expired|invalid|revoked)|sign in again|log ?in again|refresh token/i;

const careOf = (user: User) => one<Care>("SELECT * FROM care WHERE user_id = ?", user.id) ?? { user_id: user.id, every: 0, next_at: null, last_at: null, last: null, chat_id: null };
/** Once a day is at nine in the morning, in the time zone of the company. */
function nextAt(every: number, now = Date.now()) {
  if (every < 1440) return now + every * MINUTE;
  const zone = (timeZone: string) => new Date(new Date(now).toLocaleString("en-US", { timeZone })).getTime(), offset = zone(config.timezone) - zone("UTC"), day = 1440 * MINUTE, nine = Math.floor((now + offset) / day) * day - offset + 540 * MINUTE;
  return nine > now ? nine : nine + day;
}
export function setCare(user: User, every: number) {
  run("INSERT INTO care (user_id, every, next_at) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET every = excluded.every, next_at = excluded.next_at", user.id, every, every ? nextAt(every) : null);
}
/** For the panel beside the chat and for the settings. */
export const careView = (user: User) => {
  const { every, next_at, last_at, last } = careOf(user);
  return { every, next: next_at, last: last_at, result: last, problems: all<{ text: string; at: number }>("SELECT text, at FROM troubles WHERE user_id = ? ORDER BY at DESC", user.id) };
};

/** Who hears what a bot cannot solve: the person it belongs to, or whoever made the shared bot, if they still manage bots. */
function managerOf(user: User) {
  const bot = getBot(user.id);
  if (!bot) return user;
  const maker = getUser(one<{ made_by: string | null }>("SELECT made_by FROM bots WHERE user_id = ?", bot.id)?.made_by ?? "");
  return maker?.active && isStaff(maker) ? maker : one<User>("SELECT * FROM users WHERE role = 'owner'")!;
}
/** Koup writes a line into the chat of a bot with the person who manages it. */
function tell(user: User, kind: "care" | "schedule", data: { text: string } & Record<string, unknown>, agentText: string) {
  const chat = openMain(user, managerOf(user), "News from Koup", DEFAULT_MODEL, "medium");
  addNote(chat.id, kind, data, agentText.slice(0, 20_000));
  run("UPDATE chats SET unread = 1, updated_at = ?, preview = ? WHERE id = ?", Date.now(), previewOf(data.text), chat.id);
  publish(user.id, { type: "chats" });
}

/** Writes down what does not work. Returns how often it was seen, one after the other. */
function trouble(id: string, user: User, text: string) {
  run("INSERT INTO troubles (id, user_id, text, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET text = excluded.text, at = excluded.at, count = count + 1", id, user.id, text, Date.now());
  return one<Trouble>("SELECT * FROM troubles WHERE id = ?", id)!;
}
/** The login is shared, so one answer from anyone shows that it works again. */
const loginWorks = () => run("DELETE FROM troubles WHERE id LIKE 'login/%'");
const solved = (id: string) => run("DELETE FROM troubles WHERE id = ?", id).changes > 0;
/** One time for each problem, however often it is seen. */
function tellOnce(found: Trouble, user: User, text: string) {
  if (!run("UPDATE troubles SET told = 1 WHERE id = ? AND told = 0", found.id).changes) return;
  tell(user, "care", { text }, `Koup told the person in this chat: ${text}`);
}
/** The login and its limit are the same for all bots, so one person hears it one time. */
function noLogin(user: User, error: string) {
  const first = !one("SELECT 1 AS found FROM troubles WHERE id LIKE 'login/%'"), found = trouble(`login/${user.id}`, user, `ChatGPT did not answer: ${error}`);
  const owner = one<User>("SELECT * FROM users WHERE role = 'owner'")!;
  if (first) tellOnce(found, owner, `ChatGPT did not answer, so the bots cannot work now. It said: ${error}`);
}
const short = (text: string) => { const line = text.replace(/\s+/g, " ").trim(); return line.length > 300 ? `${line.slice(0, 299)}…` : line || "It gave no reason."; };
/** The bot gets the facts and finds the way itself. */
const wakeToFix = (user: User, chat: Chat, text: string, notes: string[] = []) => sendOrWait(user, chat, text, [], notes, undefined, { talk: { kind: "fix", bot: true, name: "Koup" } });

/** Called for every result of a schedule. */
export function scheduleEnded(user: User, job: { id: string; name: string }, chat: Chat, at: number, failed: boolean, text: string) {
  if (!failed) return solvedJob(user, job.id);
  // Another app can say "401" or "rate limit" too, so ChatGPT itself is asked first.
  if (OUTSIDE.test(text)) return void chatGptWorks().then((works) => works ? jobFailed(user, job, chat, at, text) : noLogin(user, short(text))).catch((error) => console.error(`self-check of ${user.profile}: ${(error as Error).message}`));
  jobFailed(user, job, chat, at, text);
}
function jobFailed(user: User, job: { id: string; name: string }, chat: Chat, at: number, text: string) {
  const id = `job/${job.id}`, found = trouble(id, user, `The schedule "${job.name}" did not work: ${short(text)}`);
  // Old results can arrive late, for example after the computer was off. Nobody tried to repair those, so the next one counts as the first.
  if (!user.active || Date.now() - at > 6 * 60 * MINUTE) return void run("UPDATE troubles SET count = count - 1 WHERE id = ?", id);
  if (found.count === 1) wakeToFix(user, chat, `Your schedule "${job.name}" just failed: ${short(text)}\nFind out why. Repair it and do the work that is missing now, if you can.`, ["Koup asks this itself, for the people who manage you. Changing this one schedule to repair it is allowed. (manages you)"]);
  else tellOnce(found, user, `The schedule "${job.name}" failed again, and the bot could not repair it by itself. It said: ${short(text)}`);
}

/** A schedule that had nothing to say worked too. */
export const solvedJob = (user: User, id: string) => { solved(`job/${id}`); loginWorks(); };

/** Called at the end of every answer. True when nobody needs to hear about it. */
cared.ended = (user, live, status, error, text) => {
  const kind = live.input?.talk?.kind;
  if (status === "completed") loginWorks();
  else if (status === "failed" && error && OUTSIDE.test(error)) noLogin(user, short(error));
  if (kind === "wake") return wokeUp(user, live, status, error, text);
  // An answer that broke off in the middle is finished once. A message that never reached Hermes can be sent again by the person.
  if (live.runId && !live.about && kind !== "fix" && user.active && (status === "interrupted" || (status === "failed" && !OUTSIDE.test(error ?? ""))) && Date.now() - live.startedAt < 6 * 60 * MINUTE)
    setTimeout(() => { const chat = getChat(live.chatId); if (chat) wakeToFix(user, chat, `Your last answer here broke off${error ? `: ${short(error)}` : "."}\nLook at what is already done, then finish it.`); });
  return false;
};

function wokeUp(user: User, live: LiveRun, status: string, error: string | null, text: string) {
  const quiet = status !== "completed" || !text.trim() || SILENT.test(text) || text.trim().endsWith("[SILENT]"), id = `wake/${user.id}`;
  run("UPDATE care SET last_at = ?, last = ? WHERE user_id = ?", Date.now(), status !== "completed" ? status === "cancelled" ? "quiet" : "failed" : quiet ? "quiet" : "news", user.id);
  if (status === "completed") solved(id);
  else if (status !== "cancelled" && !OUTSIDE.test(error ?? "")) { const found = trouble(id, user, `It could not check in by itself: ${short(error ?? "")}`); if (found.count === 3) tellOnce(found, user, `This bot tried to check in by itself three times, and it did not work. It said: ${short(error ?? "")}`); }
  // Someone's own bot says it in the one chat. For a shared bot the chat of its check-ins is the place, like for a routine.
  if (!quiet && !getBot(user.id)) { tell(user, "schedule", { name: "Check-in", text, failed: false, artifacts: [] }, `You checked in by yourself and posted this in the chat:\n${text}`); return true; }
  return quiet;
}

/** What Koup knows and the bot may not: answers that never came, and what does not work. */
function facts(user: User, care: Care) {
  const open = all<{ name: string; text: string; at: number }>("SELECT users.name, bot_messages.text, bot_messages.at FROM bot_messages JOIN users ON users.id = to_id WHERE from_id = ? AND wants = 1 AND status = 'sent' AND (? OR person_id IS NULL) AND at > ? ORDER BY at", user.id, Number(!getBot(user.id)), Date.now() - 7 * 1440 * MINUTE);
  const broken = all<Trouble>("SELECT * FROM troubles WHERE user_id = ?", user.id);
  return [care.last_at ? `Your last check-in was at ${new Date(care.last_at).toISOString()}.` : "This is your first check-in.",
    ...open.map((item) => `${item.name} has not answered yet: "${short(item.text)}" (${new Date(item.at).toISOString()})`), ...broken.map((item) => item.text)].join("\n");
}
/** False when it is already checking in. */
export function wake(user: User) {
  const care = careOf(user), bot = getBot(user.id);
  let chat = care.chat_id ? getChat(care.chat_id) : null;
  if (chat && liveRuns.has(chat.id)) return false;
  chat ??= newChat(user, "Check-ins", DEFAULT_MODEL, "medium");
  run("INSERT INTO care (user_id, chat_id, next_at) VALUES (?1, ?2, NULL) ON CONFLICT DO UPDATE SET chat_id = excluded.chat_id, next_at = ?3", user.id, chat.id, care.every ? nextAt(care.every) : null);
  sendOrWait(user, chat, `Nobody wrote to you. You woke up by yourself to look after ${bot ? "your job" : `${user.name}'s work`}. People see your answer, the answer [SILENT] shows nothing.\n\n${facts(user, care)}`, [], [], undefined, { talk: { kind: "wake", bot: true, name: "Koup" } });
  return true;
}

const started = Date.now();
/** Schedules that did not start in time, and apps that lost their connection. */
async function look() {
  for (const user of all<User>("SELECT * FROM users WHERE active = 1 AND id IN (SELECT user_id FROM schedules)")) {
    const jobs = await hermes<{ jobs: Job[] }>(user, "/api/jobs?include_disabled=true").then((data) => data.jobs, () => null);
    if (!jobs) continue;
    const mine = new Set(jobs.map((job) => job.id));
    for (const row of all<Trouble>("SELECT * FROM troubles WHERE user_id = ? AND (id LIKE 'job/%' OR id LIKE 'late/%')", user.id)) if (!mine.has(row.id.split("/")[1]!)) solved(row.id);
    for (const job of jobs) {
      const id = `late/${job.id}`, due = job.enabled && job.next_run_at ? Date.parse(job.next_run_at) : NaN;
      // After the computer was off, Hermes needs a moment to catch up.
      if (!(Date.now() - Math.max(due, started) > 15 * MINUTE)) { solved(id); continue; }
      tellOnce(trouble(id, user, `The schedule "${job.name}" did not start in time.`), user, `The schedule "${job.name}" should have started at ${new Date(due).toLocaleString("en-GB", { timeZone: config.timezone, weekday: "short", hour: "2-digit", minute: "2-digit" })}, but it did not.`);
    }
  }
  run("UPDATE mcps SET worked = 1 WHERE status = 'connected' AND worked = 0");
  for (const mcp of all<Mcp>("SELECT * FROM mcps WHERE worked = 1")) {
    const id = `app/${mcp.id}`, user = getUser(mcp.owner_id ?? "") ?? one<User>("SELECT * FROM users WHERE role = 'owner'")!;
    if (mcp.status !== "sign_in") solved(id);
    else tellOnce(trouble(id, user, `${mcp.name} is not connected any more.`), user, `${mcp.name} is not connected any more. Please connect it again under ${mcp.owner_id ? "the apps of this bot" : "Settings, Apps"}.`);
  }
  run("DELETE FROM troubles WHERE id LIKE 'app/%' AND substr(id, 5) NOT IN (SELECT id FROM mcps)");
}

export function startCare() {
  setInterval(() => {
    for (const { user_id } of all<Care>("SELECT * FROM care WHERE every > 0 AND next_at <= ? ORDER BY next_at", Date.now())) {
      const user = getUser(user_id)!;
      // Nobody is woken who is off, or who is still at the last check-in. The next time comes as usual.
      try { if (!user.active || !wake(user)) setCare(user, careOf(user).every); } catch (error) { console.error(`check-in of ${user.profile}: ${(error as Error).message}`); }
    }
  }, 5000);
  const check = () => void look().catch((error) => console.error(`self-check: ${(error as Error).message}`));
  setInterval(check, Number(process.env.KOUP_CARE_MS ?? 5 * MINUTE));
}
