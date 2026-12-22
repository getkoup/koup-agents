import { canOpenChat, canUseBot, getBot } from "./bots.ts";
import { one, type Chat, type User } from "./db.ts";
import { openCalls } from "./history.ts";
import type { Step, Talk } from "./transcript.ts";

/** What is happening right now: one entry per chat that is answering. */
export type LiveRun = { chatId: string; userId: string; runId: string; input: { text: string; files: string[]; from?: string; talk?: Talk } | null; /** The message between bots that this answers. */ about?: { id: string; more?: boolean }; text: string; steps: Step[]; startedAt: number; state?: LiveState; place?: boolean };
/** Before Hermes has said it started: "queued" while the person's other chats use all places, "starting" while Koup sends the message, "waiting" while Hermes has no free place, "stopping" when the person pressed stop. */
export type LiveState = "queued" | "starting" | "waiting" | "stopping";
export const liveRuns = new Map<string, LiveRun>();

/** How many chats of one person, or of one bot, work at the same time. The others wait for their turn. Schedules are separate, see `writeProfileConfig`. */
export const PLACES = 3;
/** Whether this message may start now. The map keeps the order in which the messages came. */
export function mayStart(live: LiveRun) {
  const mine = [...liveRuns.values()].filter((item) => item.userId === live.userId);
  return mine.filter((item) => item.place).length < PLACES && mine.find((item) => !item.place && item.state !== "stopping") === live;
}

/** People whose Hermes profile has connected to Koup's app tools since Koup started. */
export const connectedProfiles = new Set<string>();

type Listener = (event: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();
/** How to end the open connection of a tab, and the login it was opened with. */
const lines = new Map<Listener, { userId: string; login: string; close: () => void }>();
/** Someone who is logged out hears nothing more, also in a tab that is still open. `only` or `but` is one login. */
export const hangUp = (userId: string, { only, but }: { only?: string; but?: string } = {}) => { for (const line of [...lines.values()]) if (line.userId === userId && (!only || line.login === only) && line.login !== but) line.close(); };
export function listen(userId: string, listener: Listener, login: string, close: () => void) {
  lines.set(listener, { userId, login, close });
  const set = listeners.get(userId) ?? new Set<Listener>();
  listeners.set(userId, set.add(listener));
  return () => { set.delete(listener); lines.delete(listener); };
}
/** Goes to every open tab. */
export const tellEveryone = (event: Record<string, unknown>) => listeners.forEach((set) => set.forEach((listener) => listener(event)));
export const publishTo = (people: string[], event: Record<string, unknown>) => { for (const id of new Set(people)) listeners.get(id)?.forEach((listener) => listener(event)); };
/** What happens to a bot goes to the people who can use it, and what happens in a chat only to those who can open that chat. */
export function publish(userId: string, event: Record<string, unknown>) {
  if (!getBot(userId)) return void listeners.get(userId)?.forEach((listener) => listener(event));
  const chat = typeof event.chatId === "string" ? one<Chat>("SELECT * FROM chats WHERE id = ?", event.chatId) : null;
  for (const [id, set] of listeners) {
    const user = set.size ? one<User>("SELECT * FROM users WHERE id = ? AND active = 1", id) : null;
    if (user && (chat ? canOpenChat(user, chat) : canUseBot(user, userId))) set.forEach((listener) => listener(event));
  }
}

/** Where a call of a Koup tool came from. `jobs` is there when it was a scheduled run: the jobs that run now. */
export type Caller = { chatId: string | null; unsure: boolean; jobs?: string[] };
/**
 * Hermes does not say which chat a call is from, but it saves every call in its database before it makes it. So Koup looks there who is inside exactly this call.
 * Only when that finds nothing, for example for a call out of a script, the steps of the running answers are used. A card is never shown on a guess.
 */
export async function callingChat(user: User, tool: string, args: unknown): Promise<Caller> {
  for (let i = 0; ; i++) {
    const found = new Map<string, Caller>();
    for (const call of openCalls(user, tool, args)) {
      const chatId = call.sessions.find((id) => liveRuns.get(id)?.userId === user.id);
      if (chatId) found.set(chatId, { chatId, unsure: false });
      else if (call.jobs) found.set(`job ${call.sessions[0]}`, { chatId: null, unsure: false, jobs: call.jobs });
    }
    if (found.size) return found.size === 1 ? [...found.values()][0]! : { chatId: null, unsure: true };
    const runs = [...liveRuns.values()].filter((item) => item.userId === user.id);
    const inside = runs.filter((item) => item.steps.some((step) => !step.done && /koup|artifact|tool_call|delegat|execute_code/.test(step.tool)));
    // The news that a tool has started can arrive just after the call itself.
    if (i >= 3 && inside.length === 1) return { chatId: inside[0]!.chatId, unsure: false };
    if (!runs.length || i === 9) return { chatId: null, unsure: inside.length > 1 };
    await Bun.sleep(100);
  }
}
