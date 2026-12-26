import { faceOf } from "./behave.ts";
import { getBot } from "./bots.ts";
import { all, one, run, type Chat, type Note, type User } from "./db.ts";
import { publish } from "./live.ts";

/** Where people see what happens between bots. A bot that is asked works in a chat of its own, but its cards and words also show in the chats people look at. */
type Asked = { id: string; at: number; from_id: string; to_id: string; person_id: string | null; from_chat: string | null; to_chat: string | null };
/** The message between bots that was being worked on in this chat at that moment. */
export const askedAt = (chatId: string, at = Number.MAX_SAFE_INTEGER) => one<Asked>("SELECT * FROM bot_messages WHERE kind = 'bot' AND to_chat = ? AND at <= ? ORDER BY at DESC, rowid DESC LIMIT 1", chatId, at);
/** The chat in which the person started it all, also when one bot asked the next. */
function startOf(asked: Asked) {
  const seen = new Set<string>();
  for (let now = asked; ;) {
    if (!now.from_chat || seen.has(now.from_chat)) return now.from_chat;
    seen.add(now.from_chat);
    const above = askedAt(now.from_chat, now.at);
    if (!above) return now.from_chat;
    now = above;
  }
}
const mainOf = (botId: string, personId: string) => one<{ chat_id: string }>("SELECT chat_id FROM main_chats WHERE agent_id = ? AND person_id = ? AND fresh = 0", botId, personId)?.chat_id;

/** Shows a card also in the chat where the person asked, and in their chat with the bot that made it. */
export function placeCard(note: Pick<Note, "id" | "chat_id" | "created_at">) {
  const asked = askedAt(note.chat_id, note.created_at);
  if (!asked) return;
  for (const chatId of new Set([startOf(asked), asked.person_id ? mainOf(asked.to_id, asked.person_id) : null])) if (chatId && chatId !== note.chat_id) run("INSERT OR IGNORE INTO note_places (note_id, chat_id) VALUES (?, ?)", note.id, chatId);
}
/** Cards that already waited before Koup showed them in other chats. */
export const placeWaiting = () => { for (const note of all<Note>("SELECT * FROM notes WHERE kind IN ('confirm', 'add_app') AND json_extract(data, '$.status') = 'waiting'")) placeCard(note); };
/** Tells every chat that shows this note that it is another one now. */
export function noteChanged(noteId: string) {
  for (const chat of all<Chat>("SELECT * FROM chats WHERE id IN (SELECT chat_id FROM notes WHERE id = ?1 UNION SELECT chat_id FROM note_places WHERE note_id = ?1)", noteId)) publish(chat.user_id, { type: "chat", chatId: chat.id });
}

const label = (user: User | null, person: string | null) => !user ? "" : getBot(user.id)?.name ?? (user.id === person ? "My bot" : `${user.name}'s bot`);
const user = (id: string) => one<User>("SELECT * FROM users WHERE id = ?", id);
/** The notes of a chat, with the cards of bots that were asked from here. */
export function notesOf(chatId: string): Note[] {
  return all<Note>("SELECT * FROM notes WHERE chat_id = ?1 OR id IN (SELECT note_id FROM note_places WHERE chat_id = ?1) ORDER BY created_at", chatId).map((note) => {
    if (note.chat_id !== chatId) {
      const by = one<{ user_id: string }>("SELECT user_id FROM chats WHERE id = ?", note.chat_id)?.user_id;
      return { ...note, data: JSON.stringify({ ...JSON.parse(note.data), by: label(by ? user(by) : null, null) }) };
    }
    const asked = note.kind === "talk" ? one<Asked>("SELECT * FROM bot_messages WHERE kind = 'bot' AND id = ?", note.source?.split("/")[1] ?? "") : null;
    if (!asked) return note;
    const from = user(asked.from_id), to = user(asked.to_id);
    // Who may open this chat may also open the one behind it, because both belong to the same person.
    return { ...note, data: JSON.stringify({ ...JSON.parse(note.data), from: label(from, asked.person_id), fromFace: from && faceOf(from), toFace: to && faceOf(to), toId: asked.to_id, chat: asked.to_chat }) };
  });
}
/** Chats in which a bot only works for another one. Everything in them shows in the main chats, so they are not in the lists. */
export const isBehind = (chatId: string) => Boolean(one("SELECT 1 AS found FROM bot_messages WHERE kind = 'bot' AND person_id IS NOT NULL AND to_chat = ?", chatId));
