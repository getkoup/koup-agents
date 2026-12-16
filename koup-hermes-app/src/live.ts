import type { Step } from "./transcript.ts";

/** What is happening right now: one entry per chat that is answering. */
export type LiveRun = { chatId: string; userId: string; runId: string; input: { text: string; files: string[] } | null; text: string; steps: Step[]; startedAt: number };
export const liveRuns = new Map<string, LiveRun>();

/** People whose Hermes profile has connected to Koup's app tools since Koup started. */
export const connectedProfiles = new Set<string>();

type Listener = (event: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();
export function listen(userId: string, listener: Listener) {
  const set = listeners.get(userId) ?? new Set<Listener>();
  listeners.set(userId, set.add(listener));
  return () => { set.delete(listener); };
}
export const publish = (userId: string, event: Record<string, unknown>) => listeners.get(userId)?.forEach((listener) => listener(event));

/** The chat an app call came from: the person's run that is inside a Koup tool now, else their newest run. */
export function callingChat(userId: string) {
  const runs = [...liveRuns.values()].filter((item) => item.userId === userId).sort((a, b) => b.startedAt - a.startedAt);
  return (runs.find((item) => item.steps.some((step) => !step.done && step.tool.includes("koup"))) ?? runs[0])?.chatId ?? null;
}
