import type { Artifact } from "./artifacts.ts";
import { getBot, type ShareLevel } from "./bots.ts";
import { all, newId, one, run, type Chat, type User } from "./db.ts";
import { publish } from "./live.ts";

/** Tells everyone who has this artifact about something new. Only whoever made it happen learns in which chat. */
export function tellArtifact(artifact: Pick<Artifact, "id" | "user_id">, event: Record<string, unknown>, by?: User, chatId?: string | null) {
  if (by) publish(by.id, { ...event, id: artifact.id, chatId });
  for (const id of new Set([artifact.user_id, ...all<{ user_id: string }>("SELECT user_id FROM artifact_people WHERE artifact_id = ?", artifact.id).map((row) => row.user_id)])) if (id !== by?.id) publish(id, { ...event, id: artifact.id });
}

export const sharedPeople = (artifactId: string) => all<{ user_id: string; can_edit: number }>("SELECT user_id, can_edit FROM artifact_people WHERE artifact_id = ?", artifactId);
/** The people an artifact can be shared with, and what each of them may do now. */
export function shareList(user: User, artifact: Artifact) {
  const now = new Map(sharedPeople(artifact.id).map((row) => [row.user_id, row.can_edit ? "edit" : "view"] as const)), bot = getBot(artifact.user_id), maker = bot && one<{ made_by: string | null }>("SELECT made_by FROM bots WHERE user_id = ?", bot.id)!.made_by;
  const uses = new Set(bot ? all<{ user_id: string }>("SELECT user_id FROM bot_people WHERE bot_id = ?", bot.id).map((row) => row.user_id) : []);
  return all<User>("SELECT * FROM users WHERE active = 1 AND id <> ? AND id NOT IN (SELECT user_id FROM bots) ORDER BY name", artifact.user_id)
    .filter((person) => person.id !== user.id && !(bot && person.id === maker)).map((person) => ({ id: person.id, name: person.name, level: now.get(person.id) ?? "off", agent: uses.has(person.id) }));
}
export function share(artifact: Artifact, personId: string, level: ShareLevel | "off") {
  if (level === "off") run("DELETE FROM artifact_people WHERE artifact_id = ? AND user_id = ?", artifact.id, personId);
  else run("INSERT INTO artifact_people (artifact_id, user_id, can_edit, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET can_edit = excluded.can_edit", artifact.id, personId, Number(level === "edit"), Date.now());
  publish(personId, { type: "artifact-share", id: artifact.id });
  publish(personId, { type: "chats" });
}

/** Puts an artifact into a chat that did not make it, and remembers which suggestion was clicked. */
export function attach(chatId: string, artifactId: string, item = "") {
  run("INSERT INTO chat_artifacts (chat_id, artifact_id, item, at) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET at = excluded.at", chatId, artifactId, item, Date.now());
}
export const attached = (chatId: string) => all<{ artifact_id: string }>("SELECT DISTINCT artifact_id FROM chat_artifacts WHERE chat_id = ?", chatId).map((row) => row.artifact_id);

export type ItemStatus = "progress" | "done" | "declined" | "failed" | "unsure";
type ItemRow = { artifact_id: string; item: string; status: ItemStatus; person: string; text: string; chat_id: string | null; at: number };
export const getItem = (artifactId: string, item: string) => one<ItemRow>("SELECT * FROM artifact_items WHERE artifact_id = ? AND item = ?", artifactId, item);
export function setItem(artifactId: string, item: string, status: ItemStatus, person: string, text: string, chatId: string | null) {
  // Looking at a finished suggestion again does not open it again.
  if (status === "progress" && getItem(artifactId, item)?.status === "done") return;
  run("INSERT INTO artifact_items (artifact_id, item, status, person, text, chat_id, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET status = excluded.status, person = excluded.person, text = excluded.text, chat_id = excluded.chat_id, at = excluded.at", artifactId, item, status, person, text, chatId, Date.now());
  run("DELETE FROM artifact_pictures WHERE artifact_id = ?", artifactId);
  const artifact = one<Artifact>("SELECT * FROM artifacts WHERE id = ?", artifactId);
  if (artifact) tellArtifact(artifact, { type: "artifact-changes" });
}
/** The suggestion a change in this chat belongs to: the one the agent names, else the last clicked one that is still open. */
export function suggestionIn(chatId: string, named: unknown) {
  const rows = all<{ artifact_id: string; item: string }>("SELECT artifact_id, item FROM chat_artifacts WHERE chat_id = ? AND item <> '' ORDER BY at DESC", chatId);
  return rows.find((row) => row.item === String(named ?? "")) ?? rows.slice(0, 1).find((row) => { const now = getItem(row.artifact_id, row.item); return now?.status !== "done" && now?.chat_id === chatId; }) ?? null;
}
/** The artifact a change in this chat is about, so it is written there too: the one the agent names, else the only one this chat was opened for. */
export function artifactIn(chatId: string, named: unknown, may: (artifact: Artifact) => boolean) {
  const here = attached(chatId), id = typeof named === "string" && named ? named : here.length === 1 ? here[0]! : "", found = one<Artifact>("SELECT * FROM artifacts WHERE id = ?", id);
  return found && may(found) ? found.id : null;
}
/** Whether someone did it in another chat meanwhile. */
export const doneElsewhere = (artifactId: string, item: string, chatId: string) => { const now = getItem(artifactId, item); return now?.status === "done" && now.chat_id !== chatId ? now : null; };

const PUBLIC = "SELECT item, status, person, text, at FROM artifact_items WHERE artifact_id = ? ORDER BY at DESC LIMIT 200";
/** What happened with the suggestions of an artifact, the newest first. */
export const itemsOf = (artifactId: string) => all<{ item: string; status: ItemStatus; person: string; text: string; at: number }>(PUBLIC, artifactId);
export type History = { at: number; /** Set when this made a new version. */ version: number | null; item: string | null; status: string; person: string; what: string };
/** Everything that was done with an artifact, the newest first. The names come from the accounts, never from an agent. */
export const historyOf = (artifactId: string) => all<History>(`SELECT * FROM (
  SELECT COALESCE(done_at, at) AS at, NULL AS version, item, status, COALESCE(approved, asked) AS person, what FROM changes WHERE artifact_id = ?1 AND status NOT IN ('waiting', 'working')
  UNION ALL SELECT v.created_at, v.version, NULL, 'edit', CASE WHEN u.id IS NULL AND v.asked IS NOT NULL THEN v.asked WHEN v.asked IS NULL OR v.asked = u.name THEN COALESCE(u.name, m.name) ELSE v.asked || ', through ' || u.name END, COALESCE(v.what, CASE v.version WHEN 1 THEN 'Made it' ELSE 'Changed it' END)
    FROM artifact_versions v JOIN artifacts a ON a.id = v.artifact_id JOIN users m ON m.id = a.user_id LEFT JOIN users u ON u.id = v.by_id WHERE v.artifact_id = ?1
  UNION ALL SELECT at, NULL, NULL, 'edit', person, 'Renamed it to "' || title || '"' FROM artifact_names WHERE artifact_id = ?1) ORDER BY at DESC, version DESC LIMIT 500`, artifactId);
/** The same for an agent that opens the artifact. */
export function aboutChanges(artifactId: string) {
  const items = itemsOf(artifactId), history = historyOf(artifactId);
  if (!items.length && history.length < 2) return "";
  const WORD: Record<string, string> = { progress: "in progress", edit: "done", unsure: "not known whether it worked" };
  return `\nWhat people did with this artifact, written by Koup. Never change or invent this:\n${items.map((row) => `- ${row.item}: ${WORD[row.status] ?? row.status}, ${row.person}, ${new Date(row.at).toISOString()}`).join("\n")}${history.length ? `\nEverything that was changed, the newest first:\n${history.slice(0, 40).map((row) => `- ${new Date(row.at).toISOString()} ${row.person}${row.item ? ` (${row.item})` : ""}: ${row.what}: ${WORD[row.status] ?? row.status}`).join("\n")}` : ""}`;
}

export type ChangeRow = { id: string; at: number; done_at: number | null; user_id: string; agent: string; asked: string; approved: string | null; app: string; meta: number; tool: string; action: string; client: string | null; target: string | null; what: string; args: string; status: string; result: string | null; chat_id: string | null; artifact_id: string | null; item: string | null };
/** Writes one change into the list behind Analytics. `chat` tells who asked. */
export function addChange(user: User, change: { mcpId: string; app: string; meta: boolean; tool: string; action: string; client?: string | null; target?: string | null; what: string; args: unknown; status: string; result?: string | null; chatId?: string | null; asked?: string; artifactId?: string | null; item?: string | null }) {
  const id = newId(), bot = getBot(user.id), chat = change.chatId ? one<Chat>("SELECT * FROM chats WHERE id = ?", change.chatId) : null;
  const asked = change.asked ?? (!bot ? user.name : chat?.person_id ? one<User>("SELECT * FROM users WHERE id = ?", chat.person_id)?.name : undefined) ?? "A schedule";
  run("INSERT INTO changes (id, at, done_at, user_id, agent, asked, mcp_id, app, meta, tool, action, client, target, what, args, status, result, chat_id, artifact_id, item) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, Date.now(), change.status === "waiting" ? null : Date.now(), user.id, bot ? bot.name : `${user.name}'s agent`, asked, change.mcpId, change.app, Number(change.meta), change.tool, change.action, change.client ?? null, change.target ?? null, change.what.slice(0, 600), JSON.stringify(change.args).slice(0, 20_000), change.status, change.result?.slice(0, 2000) ?? null, change.chatId ?? null, change.artifactId ?? null, change.item ?? null);
  return id;
}
export const endChange = (id: string | undefined, status: string, approved: string, result: string | null = null) => id && run("UPDATE changes SET status = ?, approved = ?, result = ?, done_at = ? WHERE id = ?", status, approved, result?.slice(0, 2000) ?? null, Date.now(), id);
