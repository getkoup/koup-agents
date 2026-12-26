import { artifactLevel, botChats, canEditChat, canManageBot, getBot, isStaff } from "./bots.ts";
import { faceOf } from "./behave.ts";
import { all, one, type Chat, type User } from "./db.ts";
import { liveRuns } from "./live.ts";
import { getArtifact } from "./artifacts.ts";
import { careView } from "./care.ts";
import { isBehind } from "./places.ts";
import { mainChat } from "./runs.ts";
import { config } from "./config.ts";

/** The chats of an agent this person can open: all of their own agent, and of a shared one their own and the ones of its routines. */
const chatsOf = (user: User, agent: User): (Chat & { seen?: number })[] => agent.id === user.id ? all<Chat>("SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC", user.id) : botChats(user, agent.id);
const isNew = (chat: Chat & { seen?: number }) => Boolean(chat.unread) && chat.updated_at > (chat.seen ?? 0) && !liveRuns.has(chat.id);

export function otherChats(user: User, agent: User) {
  const main = mainChat(agent.id, user.id)?.id, bot = getBot(agent.id);
  return chatsOf(user, agent).filter((chat) => chat.id !== main && !isBehind(chat.id)).map((chat) => ({ id: chat.id, title: chat.title, at: chat.updated_at, routine: Boolean(bot) && chat.person_id === null, unread: isNew(chat), busy: liveRuns.has(chat.id), canDelete: canEditChat(user, chat) }));
}

type Row = { id: string; state: string };
/** The list on the left: the person's own agent first, then the shared ones, the one with the newest message on top. */
export function sideOf<T extends Row>(user: User, bots: T[]) {
  const line = (agent: User) => {
    const main = mainChat(agent.id, user.id), chats = chatsOf(user, agent);
    return { chatId: main?.id ?? null, preview: main?.preview ?? "", at: main?.updated_at ?? 0, unread: Boolean(main && chats.some((chat) => chat.id === main.id && isNew(chat))), others: chats.filter((chat) => chat.id !== main?.id && isNew(chat) && !isBehind(chat.id)).length };
  };
  const need = one("SELECT 1 AS found FROM notes WHERE json_extract(data, '$.status') = 'waiting' AND (chat_id IN (SELECT id FROM chats WHERE user_id = ?1) OR id IN (SELECT note_id FROM note_places JOIN chats ON chats.id = note_places.chat_id WHERE user_id = ?1))", user.id), works = [...liveRuns.values()].some((live) => live.userId === user.id);
  return { my: { face: faceOf(user), state: need ? "need" : works ? "work" : "idle", ...line(user) }, canMake: isStaff(user),
    bots: bots.map((row) => ({ ...row, ...line(getBot(row.id)!) })).sort((a, b) => b.at - a.at || 0) };
}

/** The moment today began, in the time zone of the company. */
function morning(now = Date.now()) {
  const zone = (timeZone: string) => new Date(new Date(now).toLocaleString("en-US", { timeZone })).getTime(), offset = zone(config.timezone) - zone("UTC"), day = 86_400_000;
  return Math.floor((now + offset) / day) * day - offset;
}
/** What an agent does now and did today, as far as this person may see it. */
const maySee = (user: User, agent: User) => agent.id === user.id || canManageBot(user, agent.id);
export function workOf(user: User, agent: User) {
  const chats = chatsOf(user, agent), mine = new Set(chats.map((chat) => chat.id)), main = mainChat(agent.id, user.id)?.id, since = morning();
  const now = [...liveRuns.values()].filter((live) => live.userId === agent.id && mine.has(live.chatId)).map((live) => ({ chatId: live.chatId, main: live.chatId === main, title: chats.find((chat) => chat.id === live.chatId)!.title, step: live.steps.findLast((step) => !step.done)?.label ?? live.steps.at(-1)?.label ?? "", text: live.input?.text.slice(0, 120) ?? "" }));
  const routines = all<{ id: string; chat_id: string; data: string; created_at: number }>("SELECT notes.id, chat_id, data, notes.created_at FROM notes JOIN chats ON chats.id = notes.chat_id WHERE chats.user_id = ? AND kind = 'schedule' AND notes.created_at >= ?", agent.id, since)
    .filter((note) => mine.has(note.chat_id)).map((note) => { const { name, failed } = JSON.parse(note.data); return { id: note.id, kind: "routine", text: String(name), failed: Boolean(failed), at: note.created_at, chatId: note.chat_id }; });
  const changes = all<{ id: string; chat_id: string | null; app: string; what: string; at: number }>("SELECT id, chat_id, app, what, COALESCE(done_at, at) AS at FROM changes WHERE user_id = ? AND status = 'done' AND COALESCE(done_at, at) >= ?", agent.id, since)
    .filter((change) => change.chat_id && mine.has(change.chat_id)).map((change) => ({ id: change.id, kind: "change", text: `${change.app}: ${change.what}`, failed: false, at: change.at, chatId: change.chat_id }));
  const made = all<{ id: string; title: string; version: number; at: number }>("SELECT artifacts.id, title, MAX(version) AS version, MAX(artifact_versions.created_at) AS at FROM artifact_versions JOIN artifacts ON artifacts.id = artifact_id WHERE artifacts.user_id = ? AND artifact_versions.created_at >= ? GROUP BY artifacts.id", agent.id, since)
    .filter((item) => artifactLevel(user, getArtifact(item.id)!)).map((item) => ({ id: item.id, kind: "artifact", text: item.title, failed: false, at: item.at, version: item.version }));
  return { care: { ...careView(agent), ...(maySee(user, agent) ? {} : { problems: [] }) }, now, done: [...routines, ...changes, ...made].sort((a, b) => b.at - a.at).slice(0, 30) };
}
