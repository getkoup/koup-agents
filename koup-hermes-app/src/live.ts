import { canOpenChat, canUseBot, getBot } from "./bots.ts";
import { one, type Chat, type User } from "./db.ts";
import type { Step } from "./transcript.ts";

/** What is happening right now: one entry per chat that is answering. */
export type LiveRun = { chatId: string; userId: string; runId: string; input: { text: string; files: string[]; from?: string } | null; text: string; steps: Step[]; startedAt: number; state?: LiveState; place?: boolean };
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
export function listen(userId: string, listener: Listener) {
  const set = listeners.get(userId) ?? new Set<Listener>();
  listeners.set(userId, set.add(listener));
  return () => { set.delete(listener); };
}
/** Goes to every open tab. */
export const tellEveryone = (event: Record<string, unknown>) => listeners.forEach((set) => set.forEach((listener) => listener(event)));
/** What happens to a bot goes to the people who can use it, and what happens in a chat only to those who can open that chat. */
export function publish(userId: string, event: Record<string, unknown>) {
  if (!getBot(userId)) return void listeners.get(userId)?.forEach((listener) => listener(event));
  const chat = typeof event.chatId === "string" ? one<Chat>("SELECT * FROM chats WHERE id = ?", event.chatId) : null;
  for (const [id, set] of listeners) {
    const user = set.size ? one<User>("SELECT * FROM users WHERE id = ? AND active = 1", id) : null;
    if (user && (chat ? canOpenChat(user, chat) : canUseBot(user, userId))) set.forEach((listener) => listener(event));
  }
}

/** The chat an app call came from: the person's run that is inside a Koup tool now, else their newest run. */
export function callingChat(userId: string) {
  const runs = [...liveRuns.values()].filter((item) => item.userId === userId).sort((a, b) => Number(Boolean(b.runId)) - Number(Boolean(a.runId)) || b.startedAt - a.startedAt);
  return (runs.find((item) => item.steps.some((step) => !step.done && step.tool.includes("koup"))) ?? runs[0])?.chatId ?? null;
}

/** Several people can talk to a bot at once, so a card may only be shown when it is certain which chat asked for it. */
export async function botCallingChat(botId: string) {
  for (let i = 0; i < 10; i++) {
    const runs = [...liveRuns.values()].filter((item) => item.userId === botId);
    const inside = runs.filter((item) => item.steps.some((step) => !step.done && /koup|tool_call|delegat|execute_code/.test(step.tool)));
    if (inside.length === 1) return { chatId: inside[0]!.chatId, unsure: false };
    if (!runs.length || i === 9) return { chatId: null, unsure: inside.length > 1 };
    // The news that a tool has started can arrive just after the call itself.
    await Bun.sleep(100);
  }
  return { chatId: null, unsure: false };
}
