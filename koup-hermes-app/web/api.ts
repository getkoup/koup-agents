/** The owner sees everything. An admin adds and deletes people and makes agents. */
export type Role = "owner" | "admin" | "user";
export const ROLES: Record<Role, string> = { owner: "Owner", admin: "Admin", user: "User" };
export type Me = { id: string; face: string; name: string; email: string; role: Role; color: string; dark: boolean; shade: string; defaultModel: string; loginEnds?: number | null; models: { id: string; label: string; long: boolean }[] };
export type ChatRow = { id: string; title: string; model: string; effort: string; unread: boolean; pinned: boolean; at: number; busy: boolean };
export type State = "idle" | "work" | "need" | "off";
type SideLine = { face: string; state: State; chatId: string | null; preview: string; at: number; unread: boolean; /** New answers in its other chats. */ others: number };
/** The list on the left. */
export type Side = { groups: { id: string; name: string; state: State; at: number; unread: boolean; preview: string; faces: string[]; people: number }[]; my: SideLine; bots: (SideLine & { id: string; name: string; label: string; on: boolean })[]; canMake: boolean };
export type Step = { id: string; label: string; done: boolean; failed: boolean };
export type ArtifactRef = { id: string; version: number };
export type ArtifactRow = { id: string; title: string; kind: string; mime: string; versions: number; at: number; chatId: string | null; chatTitle: string | null; bot?: string; /** Who shared it with this person. */ from?: string; mine?: boolean; canShare?: boolean };
/** Not written by the person: a bot asks something, or an answer comes back. */
export type Talk = { kind: "ask" | "answer" | /** Koup woke it up: for a check-in, or to repair something. */ "wake" | "fix" | "go"; bot: boolean; name: string; asked?: string };
export type Item =
  | { id: string; type: "user"; text: string; files: string[]; from?: string; talk?: Talk; at: number; /** Written while the agent was still answering. */ waiting?: boolean; /** Who wrote a waiting message. */ by?: string }
  | { id: string; type: "assistant"; text: string; steps: Step[]; artifacts: ArtifactRef[]; at: number }
  | { id: string; type: "note"; kind: string; data: any; at: number };
/** `state` is set until the agent has started. */
export type Live = { text: string; steps: Step[]; state?: "queued" | "starting" | "waiting" | "stopping" };
export type GroupItem = { id: string; at: number; from: string; name: string; /** A message, what Koup says, or a card of a bot. */ kind: string; text?: string; files?: string[]; artifacts?: ArtifactRef[]; data?: any };
export type Group = { id: string; name: string; mine: boolean; /** The bots wrote a lot to each other and wait for a person. */ held: boolean; items: GroupItem[]; artifacts: ArtifactRow[]; members: { id: string; name: string; bot: boolean; on: boolean; face?: string }[]; live: (Live & { chatId: string; bot: string })[] };
export type ChatData = { id: string; /** The group a bot answers here for. */ group?: string | null; title: string; mine: boolean; model: string; effort: string; items: Item[]; artifacts: ArtifactRow[]; liveArtifacts: ArtifactRef[]; live: Live | null; last: { status: string; error: string | null; unsent: boolean } | null; bot: { id: string; name: string; face: string; on: boolean; task: boolean } | null };
/** What a bot may do with an app. */
export type Level = "off" | "read" | "ask" | "auto";
/** A person or an agent, and what it may do with each company app. */
export type Who = { id: string; name: string; email: string; role: Role; active: boolean; face: string; levels: Record<string, Level> };
export type AppRow = { id: string; name: string; url: string; status: string; practice: boolean; meta?: boolean; can_use?: number; can_change?: number };
export type Job = { id: string; name: string; prompt: string; when: string; on: boolean; next: string | null; last: string | null; lastStatus: string | null; today: number[]; chatId: string | null };

/** Claude Code and Codex on the person's own computer. */
export type CodeKind = "claude" | "codex";
export type CodeRow = { id: string; kind: CodeKind; title: string; folder: string; state: "work" | "open" | "past"; at: number; saved: boolean };
export type Sessions = { connected: boolean; running: CodeRow[]; past: CodeRow[]; more: boolean };
/** What the person wrote, what it said, what it did, the result of that, or a small note. `n` counts from 1. */
export type CodeItem = { n: number; k: "you" | "says" | "did" | "out" | "note"; id?: string; text: string; more?: string; bad?: boolean; at: number };
export type CodeSession = CodeRow & { computer: string; online: boolean; saving: boolean; total: number; items: CodeItem[] };
export type Computer = { id: string; name: string; kinds: CodeKind[]; online: boolean; seen: number; save: boolean; old: boolean; saved: number };

/** How a bot looks after itself. `every` is in minutes, 0 is off. */
export type Care = { every: number; next: number | null; last: number | null; result: "quiet" | "news" | "failed" | null; problems: { text: string; at: number }[] };

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message); } }
export async function api<T = any>(path: string, method = "GET", body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method, ...(method === "GET" ? { signal: AbortSignal.timeout(30_000) } : { keepalive: method === "DELETE" }), ...(body === undefined ? {} : { body: form ? body : JSON.stringify(body), headers: form ? undefined : { "Content-Type": "application/json" } }) });
  } catch { throw new ApiError("Koup is not reachable. Check your connection.", 0); }
  const said = await response.json().catch(() => null), data = said ?? {};
  // Koup itself always answers with JSON. Anything else with these numbers is the server in front of it, while Koup starts again.
  if (!said && [502, 503, 504].includes(response.status)) { window.dispatchEvent(new Event("koup-away")); throw new ApiError("Koup is starting again. Please wait a moment.", response.status); }
  if (!response.ok) {
    if (response.status === 401 && path !== "/login" && path !== "/me") window.dispatchEvent(new Event("koup-logged-out"));
    throw new ApiError(data.error ?? "Something went wrong.", response.status);
  }
  return data;
}
