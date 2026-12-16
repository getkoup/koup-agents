import { artifactNews, chatArtifacts, madeSince, settleChat, type ArtifactRef } from "./artifacts.ts";
import { getBot } from "./bots.ts";
import { all, newId, one, run, type Chat, type Note, type User } from "./db.ts";
import { hermes, HermesError, hermesRaw, readEvents } from "./hermes.ts";
import { liveRuns, publish, type LiveRun } from "./live.ts";
import { buildInput, buildItems, stepLabel } from "./transcript.ts";

const DONE = new Set(["completed", "failed", "cancelled", "interrupted"]);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const getUser = (id: string) => one<User>("SELECT * FROM users WHERE id = ?", id);
export const getChat = (id: string) => one<Chat>("SELECT * FROM chats WHERE id = ?", id);

export async function chatMessages(user: User, chatId: string): Promise<any[]> {
  try { return (await hermes<{ data: any[] }>(user, `/api/sessions/${chatId}/messages?include_compacted=true&inline_images=false`)).data; }
  catch (error) { if (error instanceof HermesError && error.status === 404) return []; throw error; }
}
export async function chatItems(user: User, chatId: string) {
  const messages = await chatMessages(user, chatId);
  const notes = all<Note>("SELECT * FROM notes WHERE chat_id = ? ORDER BY created_at", chatId);
  const live = liveRuns.get(chatId);
  const items = buildItems(messages, notes);
  // The live answer is shown from the stream, so leave the half-saved copy out.
  if (live) {
    for (let i = items.length - 1; i >= 0; i--) if (items[i]!.type === "assistant" && items[i]!.at >= live.startedAt) items.splice(i, 1);
    // Hermes saves the person's message a moment after the run starts.
    if (live.input && !items.some((item) => item.type === "user" && item.at >= live.startedAt - 1000)) items.push({ id: `now-${live.startedAt}`, type: "user", ...live.input, at: live.startedAt });
  }
  return items;
}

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

export async function startRun(user: User, chat: Chat, text: string, files: string[], extra: string[] = [], from?: User) {
  // Several people can write to a bot, so it is told who this is.
  const name = from && `${from.name.replace(/\s+/g, " ")}${from.role === "owner" ? " (the owner)" : ""}`;
  if (liveRuns.has(chat.id)) throw new HermesError("This chat is still answering.", 409);
  const live: LiveRun = { chatId: chat.id, userId: user.id, runId: "", input: { text, files, ...(from ? { from: from.name } : {}) }, text: "", steps: [], startedAt: Date.now() };
  liveRuns.set(chat.id, live);
  try {
    const notes = all<Note>("SELECT * FROM notes WHERE chat_id = ? AND told_agent = 0 AND agent_text IS NOT NULL ORDER BY created_at", chat.id), news = artifactNews(user, chat.id);
    const body = { session_id: chat.id, input: buildInput(text, files, [...notes.map((note) => note.agent_text!), ...news.texts, ...extra], name), model: chat.model, provider: "openai-codex", model_options: { reasoning_effort: chat.effort } };
    const started = await hermes<{ run_id: string }>(user, "/v1/runs", { method: "POST", body: JSON.stringify(body), headers: { "Idempotency-Key": newId() } });
    live.runId = started.run_id;
    run("INSERT INTO runs (id, chat_id, status, started_at) VALUES (?, ?, 'running', ?)", started.run_id, chat.id, live.startedAt);
    for (const note of notes) run("UPDATE notes SET told_agent = 1 WHERE id = ? AND agent_text = ?", note.id, note.agent_text);
    news.told();
    run("UPDATE chats SET updated_at = ? WHERE id = ?", Date.now(), chat.id);
  } catch (error) { liveRuns.delete(chat.id); throw error; }
  publish(user.id, { type: "chats" });
  publish(user.id, { type: "live", chatId: chat.id, text: "", steps: [] });
  void follow(user, live);
}

async function follow(user: User, live: LiveRun) {
  const show = () => publish(user.id, { type: "live", chatId: live.chatId, text: live.text, steps: live.steps });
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
        if (Date.now() - lastShown > 60) { lastShown = Date.now(); show(); }
      } else if (event.event === "tool.started") {
        newPart = true;
        live.steps.push({ id: event.tool_call_id, tool: event.tool, label: stepLabel(event.tool, {}, event.preview), done: false, failed: false });
        show();
      } else if (event.event === "tool.completed") {
        const step = live.steps.find((item) => item.id === event.tool_call_id);
        if (step) { step.done = true; step.failed = Boolean(event.error); }
        if (String(event.tool).startsWith("cronjob") || event.tool === "tool_call") void linkSchedules(user, live.chatId).catch(() => {});
        show();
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
  finish(user, live, status, error);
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

function finish(user: User, live: LiveRun, status: string, error: string | null) {
  liveRuns.delete(live.chatId);
  run("UPDATE runs SET status = ?, error = ? WHERE id = ?", status, error, live.runId);
  run("UPDATE chats SET updated_at = ?, unread = 1 WHERE id = ?", Date.now(), live.chatId);
  publish(user.id, { type: "done", chatId: live.chatId, status, error });
  publish(user.id, { type: "chats" });
}

export async function stopRun(user: User, chatId: string) {
  const live = liveRuns.get(chatId);
  if (live?.runId) await hermes(user, `/v1/runs/${live.runId}/stop`, { method: "POST", body: "{}" });
}

/** Picks up answers that were still running when Koup was restarted. */
export function resumeRuns() {
  for (const row of all<{ id: string; chat_id: string; started_at: number }>("SELECT id, chat_id, started_at FROM runs WHERE status = 'running'")) {
    const chat = getChat(row.chat_id), user = chat && getUser(chat.user_id);
    if (!user) continue;
    const live: LiveRun = { chatId: row.chat_id, userId: user.id, runId: row.id, input: null, text: "", steps: [], startedAt: row.started_at };
    liveRuns.set(row.chat_id, live);
    void follow(user, live);
  }
}
