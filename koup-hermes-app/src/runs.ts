import { artifactNews, chatArtifacts, madeSince, settleChat, type ArtifactRef } from "./artifacts.ts";
import { canManageBot, getBot } from "./bots.ts";
import { all, newId, one, run, type Chat, type Note, type User } from "./db.ts";
import { keepPictures } from "./files.ts";
import { hermes, HermesError, hermesRaw, readEvents } from "./hermes.ts";
import { chatMessages } from "./history.ts";
import { liveRuns, mayStart, publish, type LiveRun } from "./live.ts";
import { notesOf } from "./places.ts";
import { skillCommands, skillNote } from "./models.ts";
import { buildInput, buildItems, readInput, stepLabel, type Item, type Talk } from "./transcript.ts";

const DONE = new Set(["completed", "failed", "cancelled", "interrupted"]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const getUser = (id: string) => one<User>("SELECT * FROM users WHERE id = ?", id);
export const getChat = (id: string) => one<Chat>("SELECT * FROM chats WHERE id = ?", id);

/** With `whole` also the answer that is being finished right now. */
export async function chatItems(user: User, chatId: string, whole = false) {
  const messages = await chatMessages(user, chatId);
  const notes = notesOf(chatId);
  const live = whole ? undefined : liveRuns.get(chatId);
  const items = buildItems(messages, notes);
  // A check-in that found nothing new is not shown.
  if (!whole) for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!, end = items.findIndex((other, at) => at > i && other.type === "user"), rest = items.slice(i + 1, end < 0 ? undefined : end);
    if (item.type !== "user" || item.talk?.kind !== "wake" || (live && end < 0)) continue;
    const said = rest.filter((other) => other.type === "assistant").map((other) => other.text).join("\n").trim();
    if (!said || said.endsWith("[SILENT]")) { const gone = new Set<Item>([item, ...rest.filter((other) => other.type === "assistant")]); items.splice(0, items.length, ...items.filter((other) => !gone.has(other))); }
  }
  // A message that Hermes never saved is still shown where it was written.
  for (const row of all<{ id: string; started_at: number; send: string }>("SELECT id, started_at, send FROM runs WHERE chat_id = ? AND send IS NOT NULL AND status NOT IN ('starting', 'running', 'next') ORDER BY started_at", chatId)) {
    const { input } = readSend(row.send)!, saved = readInput(buildInput(input.text, [], [])).text, next = items.findIndex((item) => item.at > row.started_at);
    if (items.some((item) => item.type === "user" && item.text === saved && item.at >= row.started_at - 1000)) continue;
    items.splice(next < 0 ? items.length : next, 0, { id: `sent-${row.id}`, type: "user", ...input, at: row.started_at });
  }
  // The live answer is shown from the stream, so leave the half-saved copy out.
  if (live) {
    for (let i = items.length - 1; i >= 0; i--) if (items[i]!.type === "assistant" && items[i]!.at >= live.startedAt) items.splice(i, 1);
    // Hermes saves the person's message a moment after the run starts.
    if (live.input && !items.some((item) => item.type === "user" && item.at >= live.startedAt - 1000)) items.push({ id: `now-${live.startedAt}`, type: "user", ...live.input, at: live.startedAt });
  }
  for (const row of waitingRows(chatId)) { const { input, by } = readSend(row.send)!; items.push({ id: row.id, type: "user", ...input, at: row.started_at, waiting: true, ...(by ? { by } : {}) }); }
  return items;
}
/** Messages someone wrote while the agent was still answering. They start by themselves, one after the other. */
const waitingRows = (chatId: string) => all<{ id: string; started_at: number; send: string }>("SELECT id, started_at, send FROM runs WHERE chat_id = ? AND status = 'next' ORDER BY started_at, rowid", chatId);

/** The one chat of a person with an agent, or nothing before the first message. */
export const mainChat = (agentId: string, personId: string) => one<Chat>("SELECT chats.* FROM main_chats JOIN chats ON chats.id = main_chats.chat_id WHERE agent_id = ? AND main_chats.person_id = ? AND fresh = 0", agentId, personId);
export function openMain(agent: User, person: User, title: string, model: string, effort: string) {
  const now = mainChat(agent.id, person.id);
  if (now) return now;
  const own = agent.id === person.id, before = one<{ chat_id: string }>("SELECT chat_id FROM main_chats WHERE agent_id = ? AND person_id = ?", agent.id, person.id), chat = newChat(agent, title, model, effort, own ? null : person.id);
  run("INSERT INTO main_chats (agent_id, person_id, chat_id) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET chat_id = excluded.chat_id, fresh = 0", agent.id, person.id, chat.id);
  // The results of someone's own schedules come to the chat they look at. The first time that counts for all of them.
  if (own && before) run("UPDATE schedules SET chat_id = ? WHERE user_id = ? AND chat_id = ?", chat.id, agent.id, before.chat_id);
  else if (own) run("UPDATE schedules SET chat_id = ? WHERE user_id = ?", chat.id, agent.id);
  return chat;
}
/** The start of an answer, for the list of agents. */
export const previewOf = (text: string) => { const line = text.replace(/```[\s\S]*?(```|$)/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim(); return line.length > 120 ? `${line.slice(0, 119)}…` : line; };

/** The artifacts a chat shows, with their current title and newest version. */
export function artifactsFor(user: User, chatId: string, items: Awaited<ReturnType<typeof chatItems>>) {
  const live = liveRuns.get(chatId), liveArtifacts = live ? madeSince(chatId, live.startedAt) : [];
  const shown = items.flatMap((item): ArtifactRef[] => item.type === "assistant" ? item.artifacts : item.type === "note" ? item.data.artifacts ?? [] : []);
  return { artifacts: chatArtifacts(user, chatId, shown.map((ref) => ref.id)), liveArtifacts };
}

/** `personId` is only for chats with a bot: the person who talks to it, or nobody for a task chat. */
export function newChat(user: User, title: string, model: string, effort: string, personId: string | null = null) {
  const id = `koup_${newId()}`, now = Date.now(), clean = title.replace(/\s+/g, " ").trim();
  const name = clean.length > 60 ? `${clean.slice(0, 58).replace(/\s+\S*$/, "")}…` : clean;
  run("INSERT INTO chats (id, user_id, title, model, effort, created_at, updated_at, person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, user.id, name || "New chat", model, effort, now, now, personId);
  return getChat(id)!;
}

/** Remembers which chat each new schedule was made in. */
async function linkSchedules(user: User, chatId: string) {
  for (const message of await chatMessages(user, chatId)) {
    if (message.role !== "tool" || typeof message.content !== "string" || !message.content.includes('"job_id"')) continue;
    if (!String(message.tool_name ?? "").match(/^(cronjob|tool_call)/)) continue;
    try {
      const value = JSON.parse(message.content), job = value.job ?? value;
      const jobId = value.job_id ?? job.job_id, name = String(value.name ?? job.name ?? "Schedule");
      if (typeof jobId !== "string" || one("SELECT 1 AS found FROM schedules WHERE job_id = ?", jobId)) continue;
      // Each task of a bot gets its own chat, which everyone who can use the bot sees.
      const bot = getBot(user.id), model = getChat(chatId)?.model;
      run("INSERT OR IGNORE INTO schedules (job_id, user_id, chat_id, name) VALUES (?, ?, ?, ?)", jobId, user.id, bot && model ? newChat(user, name, model, "medium").id : chatId, name);
      if (bot) publish(user.id, { type: "chats" });
    } catch { /* not a schedule result */ }
  }
}

async function linkArtifacts(user: User, chatId: string) {
  settleChat(user, chatId, buildItems(await chatMessages(user, chatId), []).flatMap((item) => item.type === "assistant" ? item.artifacts : []));
}

/** The message of a run as Koup keeps it. `body` is what goes to Hermes, the same at every try. */
type Send = { input: { text: string; files: string[]; from?: string; talk?: Talk }; about?: LiveRun["about"]; name?: string; /** Who wrote it. */ by?: string; extra: string[]; body?: string };
const readSend = (value: string | null) => value ? JSON.parse(value) as Send : null;
/** For what comes from a bot and not from a person, and for which message the answer is. */
export type Between = { talk: Talk; about?: LiveRun["about"] };
/** Is told when the answer to a message between bots is ready, before the run is marked as done, so a restart cannot lose it. Set by `messages.ts`. */
export const answered = { tell: async (_about: NonNullable<LiveRun["about"]>, _status: string, _error: string | null, _text: string) => {} };
/** Is told how every answer ended. It says whether nobody needs to hear of it. Set by `care.ts`. */
export const cared = { ended: (_user: User, _live: LiveRun, _status: string, _error: string | null, _text: string): boolean => false };
/** Posts the answer of a bot in the group it was given for. Set by `groups.ts`. */
export const grouped = { ended: (_user: User, _live: LiveRun, _chat: Chat, _status: string, _error: string | null, _text: string, _id: string) => {} };
const tell = (about: NonNullable<LiveRun["about"]>, status: string, error: string | null, text: string) => answered.tell(about, status, error, text).catch((problem) => console.error(`answer to message ${about.id}: ${(problem as Error).message}`));
const WAIT = 2000, GIVE_UP = 30 * 60_000;

function sendOf(user: User, text: string, files: string[], extra: string[], from?: User, between?: Between): Send {
  // Several people can write to a bot, so it is told who this is.
  const name = from && `${from.name.replace(/\s+/g, " ")}${canManageBot(from, user.id) ? " (manages you)" : ""}`;
  return { input: { text, files, ...(from ? { from: from.name } : {}), ...(between ? { talk: between.talk } : {}) }, ...(between?.about ? { about: between.about } : {}), ...(name ? { name } : {}), ...(from ? { by: from.id } : {}), extra };
}
/** Starts the message, or keeps it until the agent is done with the one before. */
export function sendOrWait(user: User, chat: Chat, text: string, files: string[], extra: string[] = [], from?: User, between?: Between) {
  if (!liveRuns.has(chat.id) && !waitingRows(chat.id).length) return startRun(user, chat, text, files, extra, from, between);
  run("INSERT INTO runs (id, chat_id, status, started_at, send) VALUES (?, ?, 'next', ?, ?)", newId(), chat.id, Date.now(), JSON.stringify(sendOf(user, text, files, extra, from, between)));
  publish(user.id, { type: "chat", chatId: chat.id });
}
/** Whether something is already going to be read here after the answer that is being written. */
export const waits = (chatId: string) => waitingRows(chatId).length > 0;
/** Whether this person wrote the message that waits. */
export const wroteWaiting = (person: User, chatId: string, id: string) => waitingRows(chatId).some((row) => row.id === id && readSend(row.send)!.by === person.id);
export function forgetWaiting(user: User, chatId: string, id: string) {
  const row = waitingRows(chatId).find((item) => item.id === id), about = row && readSend(row.send)!.about;
  if (!row || !run("DELETE FROM runs WHERE id = ? AND chat_id = ? AND status = 'next'", id, chatId).changes) throw new HermesError("This message has already started.", 409);
  if (about) void tell(about, "cancelled", null, "");
  publish(user.id, { type: "chat", chatId });
}
/** Forgets everything that waits in a chat. A bot that waits for an answer hears that none comes. */
export function dropWaiting(chatId: string) {
  const rows = waitingRows(chatId);
  run("DELETE FROM runs WHERE chat_id = ? AND status = 'next'", chatId);
  for (const row of rows) { const { about } = readSend(row.send)!; if (about) void tell(about, "cancelled", null, ""); }
}
function startNext(chatId: string) {
  const chat = getChat(chatId), user = chat && getUser(chat.user_id), rows = waitingRows(chatId);
  if (!user || !rows.length || liveRuns.has(chatId)) return;
  if (!user.active) {
    for (const row of rows) { const error = `${user.name} is turned off.`, { about } = readSend(row.send)!; if (about) void tell(about, "failed", error, ""); run("UPDATE runs SET status = 'failed', error = ? WHERE id = ?", error, row.id); }
    return;
  }
  const now = Date.now(), row = rows[0]!;
  run("UPDATE runs SET status = 'starting', started_at = ? WHERE id = ?", now, row.id);
  begin(user, chat, row.id, readSend(row.send)!, now);
}

/** Saves the message and returns at once. Koup then keeps trying until Hermes has it, also after a restart. */
export function startRun(user: User, chat: Chat, text: string, files: string[], extra: string[] = [], from?: User, between?: Between) {
  if (liveRuns.has(chat.id)) throw new HermesError("This chat is still answering.", 409);
  const id = newId(), now = Date.now(), send = sendOf(user, text, files, extra, from, between);
  run("INSERT INTO runs (id, chat_id, status, started_at, send) VALUES (?, ?, 'starting', ?, ?)", id, chat.id, now, JSON.stringify(send));
  run("UPDATE chats SET updated_at = ? WHERE id = ?", now, chat.id);
  begin(user, chat, id, send, now);
}

/** Sends a message again that never reached Hermes. */
export function retryRun(user: User, chatId: string) {
  if (liveRuns.has(chatId)) throw new HermesError("This chat is still answering.", 409);
  const last = lastRun(chatId), send = last && readSend(last.send), now = Date.now();
  if (!last || !send || !last.unsent) throw new HermesError("There is nothing to send again.", 409);
  run("UPDATE runs SET status = 'starting', error = NULL, started_at = ? WHERE id = ?", now, last.id);
  begin(user, getChat(chatId)!, last.id, send, now);
}

/** `unsent` says that the message never reached Hermes, so sending it again cannot do the work twice. */
export function lastRun(chatId: string) {
  const row = one<{ id: string; status: string; error: string | null; send: string | null }>("SELECT id, status, error, send FROM runs WHERE chat_id = ? AND status <> 'next' ORDER BY started_at DESC LIMIT 1", chatId);
  return row && { ...row, unsent: row.status === "failed" && Boolean(row.send) && /^[0-9a-f]{8}-/.test(row.id) };
}

function begin(user: User, chat: Chat, id: string, send: Send, startedAt: number) {
  const live: LiveRun = { chatId: chat.id, userId: user.id, runId: "", input: send.input, about: send.about, text: "", steps: [], startedAt, state: "starting" };
  liveRuns.set(chat.id, live);
  publish(user.id, { type: "chats" });
  show(user, live);
  void deliver(user, chat, live, id, send).catch((error) => {
    console.error(`message in ${chat.id}: ${(error as Error).stack}`);
    if (liveRuns.get(chat.id) === live) void finish(user, live, "failed", "Koup could not send the message.", id);
  });
}

/** Brings the message to Hermes. Every try has the same key and the same body, so Hermes starts the work only once. */
async function deliver(user: User, chat: Chat, live: LiveRun, id: string, send: Send) {
  let told = () => {}, unsure = Boolean(send.body);
  // With a finished body it had a place before Koup restarted, and Hermes may already be working on it.
  live.place = unsure;
  while (!live.place) {
    if (live.state === "stopping") return finish(user, live, "cancelled", null, id);
    if (mayStart(live)) { live.place = true; if (live.state === "queued") { live.state = "starting"; show(user, live); } break; }
    if (live.state !== "queued") { live.state = "queued"; show(user, live); }
    await sleep(200);
  }
  for (const began = Date.now(); ; await sleep(WAIT)) {
    if (live.state === "stopping" && !unsure) return finish(user, live, "cancelled", null, id);
    let problem: HermesError;
    try {
      if (!send.body) {
        const { text, files } = send.input, skill = text.startsWith("/") ? skillNote(text, await skillCommands(user).catch((error) => { if (later(error)) throw error; return []; })) : null;
        // The skills can take a while, and the person may have pressed stop meanwhile.
        if ((live.state as string) === "stopping") continue;
        const notes = all<Note>("SELECT * FROM notes WHERE chat_id = ? AND told_agent = 0 AND agent_text IS NOT NULL ORDER BY created_at", chat.id), news = artifactNews(user, chat.id);
        const input = buildInput(text, files, [...notes.map((note) => note.agent_text!), ...news.texts, ...send.extra, ...(skill ? [skill] : [])], send.name, send.input.talk);
        told = () => { for (const note of notes) run("UPDATE notes SET told_agent = 1 WHERE id = ? AND agent_text = ?", note.id, note.agent_text); news.told(); };
        send.body = JSON.stringify({ session_id: chat.id, input, model: chat.model, provider: "openai-codex", model_options: { reasoning_effort: chat.effort } });
        run("UPDATE runs SET send = ? WHERE id = ?", JSON.stringify(send), id);
      }
      const started = await hermes<{ run_id: string }>(user, "/v1/runs", { method: "POST", body: send.body, headers: { "Idempotency-Key": id } });
      live.runId = started.run_id;
      run("UPDATE runs SET id = ?, status = 'running' WHERE id = ?", started.run_id, id);
      told();
      if (live.state === "stopping") await hermes(user, `/v1/runs/${live.runId}/stop`, { method: "POST", body: "{}" }).catch((error) => console.warn(`stop of ${live.runId}: ${(error as Error).message}`));
      live.state = undefined;
      show(user, live);
      return void follow(user, live);
    } catch (error) { problem = error instanceof HermesError ? error : new HermesError((error as Error).message, 503); }
    if (!later(problem)) return finish(user, live, "failed", problem.message, id);
    // A full Hermes said clearly that it did not take the message. After silence it may still have it.
    const full = problem.status === 429;
    if (!full && send.body) unsure = true;
    if (!full && Date.now() - began > GIVE_UP) return finish(user, live, "failed", "Hermes did not answer for 30 minutes.", id);
    const state = live.state === "stopping" ? "stopping" : full ? "waiting" : "starting";
    if (state !== live.state) { live.state = state; show(user, live); }
  }
}
/** Whether it makes sense to try again: Hermes is busy, full or starting. */
const later = (error: unknown) => !(error instanceof HermesError) || [408, 425, 429].includes(error.status) || error.status >= 500;
const show = (user: User, live: LiveRun) => publish(user.id, { type: "live", chatId: live.chatId, text: live.text, steps: live.steps, state: live.state });

async function follow(user: User, live: LiveRun) {
  let status = "", error: string | null = null, lastShown = 0, newPart = false, seen = -1;
  // If the stream breaks, Hermes sends everything after the last event that arrived.
  for (let tries = 0; tries < 5 && !status; tries++) try {
    if (tries) await sleep(1000);
    for await (const event of readEvents(await hermesRaw(user, `/v1/runs/${live.runId}/events?last_seq=${seen}`))) {
      if (typeof event.seq === "number") { if (event.seq <= seen) continue; seen = event.seq; tries = 0; }
      // Hermes keeps only the last part of a very long answer. The whole answer shows when it is finished.
      if (event.event === "replay.truncated" && !live.text) live.text = "… ";
      if (event.event === "message.delta") {
        if (newPart && live.text) live.text += "\n\n";
        newPart = false;
        live.text += live.text ? event.delta : event.delta.trimStart();
        if (Date.now() - lastShown > 60) { lastShown = Date.now(); show(user, live); }
      } else if (event.event === "tool.started") {
        newPart = true;
        live.steps.push({ id: event.tool_call_id, tool: event.tool, label: stepLabel(event.tool, {}, event.preview), done: false, failed: false });
        show(user, live);
      } else if (event.event === "tool.completed") {
        const step = live.steps.find((item) => item.id === event.tool_call_id);
        if (step) { step.done = true; step.failed = Boolean(event.error); }
        if (String(event.tool).startsWith("cronjob") || event.tool === "tool_call") void linkSchedules(user, live.chatId).catch(() => {});
        if (event.tool === "image_generate" || event.tool === "tool_call") keepPictures(user);
        show(user, live);
      } else if (String(event.event).startsWith("run.")) {
        status = event.event.slice(4);
        if (!DONE.has(status)) { status = ""; continue; }
        error = event.error ? String(event.error) : null;
      }
    }
  } catch (problem) {
    console.warn(`run ${live.runId}: event stream ended early: ${(problem as Error).message}`);
    if (problem instanceof HermesError && problem.status === 404) break;
  }
  if (!status) ({ status, error } = await waitForEnd(user, live.runId));
  await linkSchedules(user, live.chatId).catch(() => {});
  await linkArtifacts(user, live.chatId).catch(() => {});
  keepPictures(user);
  let text = live.text;
  if (live.about || live.input?.talk?.kind === "wake" || getChat(live.chatId)?.group_id) { const last = await chatItems(user, live.chatId, true).then((items) => items.findLast((item) => item.type === "assistant" && item.at >= live.startedAt - 1000), () => undefined); if (last?.type === "assistant" && last.text) text = last.text; }
  await finish(user, live, status, error, live.runId, text);
}

/** Used when the event stream is gone, for example because Hermes restarted. */
async function waitForEnd(user: User, runId: string): Promise<{ status: string; error: string | null }> {
  let misses = 0;
  while (true) {
    try {
      const state = await hermes<any>(user, `/v1/runs/${runId}`);
      misses = 0;
      if (DONE.has(state.status)) return { status: state.status, error: state.error ? String(state.error) : null };
      if (state.status === "unknown") {
        await hermes(user, `/v1/runs/${runId}/resolve-unknown`, { method: "POST", body: JSON.stringify({ admission_id: state.admission_id, execution_generation: state.execution_generation }) });
        return { status: "interrupted", error: null };
      }
    } catch (problem) {
      if (problem instanceof HermesError && problem.status === 404) return { status: "interrupted", error: null };
      if (++misses > 60) return { status: "failed", error: "Hermes is not answering." };
    }
    await sleep(2000);
  }
}

async function finish(user: User, live: LiveRun, status: string, error: string | null, id = live.runId, text = live.text) {
  if (live.about) await tell(live.about, status, error, text);
  const chat = getChat(live.chatId);
  if (chat?.group_id) try { grouped.ended(user, live, chat, status, error, text, id); } catch (problem) { console.error(`answer in group ${chat.group_id}: ${(problem as Error).message}`); }
  const woken = live.input?.talk?.kind === "wake", quiet = cared.ended(user, live, status, error, text);
  liveRuns.delete(live.chatId);
  run(`UPDATE runs SET status = ?, error = ?${status === "completed" || woken ? ", send = NULL" : ""} WHERE id = ?`, status, error, id);
  run("UPDATE chats SET updated_at = ?, unread = CASE WHEN ? THEN unread ELSE 1 END, preview = COALESCE(NULLIF(?, ''), preview) WHERE id = ?", Date.now(), Number(Boolean(live.about) || quiet), quiet ? "" : previewOf(live.text), live.chatId);
  publish(user.id, { type: "done", chatId: live.chatId, status, error });
  publish(user.id, { type: "chats" });
  startNext(live.chatId);
}

export async function stopRun(user: User, chatId: string) {
  const live = liveRuns.get(chatId);
  if (live?.runId) await hermes(user, `/v1/runs/${live.runId}/stop`, { method: "POST", body: "{}" });
  else if (live) { live.state = "stopping"; show(user, live); }
}

/** Picks up messages and answers that were still going when Koup was restarted. What was already working comes first, so it keeps its place. */
export function resumeRuns() {
  for (const row of all<{ id: string; chat_id: string; started_at: number; status: string; send: string | null }>(`SELECT id, chat_id, started_at, status, send FROM runs WHERE status IN ('starting', 'running') ORDER BY status = 'running' DESC, send LIKE '%"body":%' DESC, started_at`)) {
    const chat = getChat(row.chat_id), user = chat && getUser(chat.user_id), send = readSend(row.send);
    if (!user) continue;
    if (row.status === "starting" && send) { begin(user, chat, row.id, send, row.started_at); continue; }
    const live: LiveRun = { chatId: row.chat_id, userId: user.id, runId: row.id, input: send?.input ?? null, about: send?.about, text: "", steps: [], startedAt: row.started_at, place: true };
    liveRuns.set(row.chat_id, live);
    void follow(user, live);
  }
  for (const row of all<{ chat_id: string }>("SELECT DISTINCT chat_id FROM runs WHERE status = 'next'")) startNext(row.chat_id);
}
