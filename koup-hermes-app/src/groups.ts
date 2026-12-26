import { getArtifact, madeSince, type ArtifactRef } from "./artifacts.ts";
import { faceOf } from "./behave.ts";
import { canUseBot, getBot, inGroup, isStaff } from "./bots.ts";
import { all, audit, db, newId, one, run, type Chat, type Note, type User } from "./db.ts";
import { notesOf } from "./places.ts";
import { filesIn } from "./files-in.ts";
import { hermes, HermesError } from "./hermes.ts";
import { liveRuns, publishTo } from "./live.ts";
import { askInGroup, bring, withFiles } from "./messages.ts";
import { DEFAULT_MODEL } from "./models.ts";
import { dropWaiting, getUser, grouped, newChat, previewOf, sendOrWait, stopRun } from "./runs.ts";

// Group chats: several people and shared bots in one chat. Every bot has its own Hermes chat for the group and gets what the others wrote since its last turn.
// A bot answers when someone names it. Its final answer goes into the group, and with "@Name" in there it asks another bot.

type Group = { id: string; name: string; made_by: string | null; created_at: number; talk: number; held: string | null };
type Said = { nr: number; id: string; group_id: string; at: number; from_id: string; name: string; kind: "text" | "problem" | "info"; text: string; files: string; refs: string };
type Member = User & { bot: number; told: number; seen: number; last_bot: string | null };
/** A message that waits for a person to say "Go on". `by` is the bot that waits for the answer. */
type Held = { to: string; nr: number; by?: string };
/** How often bots hand on to each other in a group before a person is asked. */
const TALK = 10;

export const getGroup = (id: string) => one<Group>("SELECT * FROM groups WHERE id = ?", id);
const membersOf = (id: string) => all<Member>(`SELECT users.*, told, seen, last_bot, EXISTS (SELECT 1 FROM bots WHERE bots.user_id = users.id) AS bot
  FROM group_members JOIN users ON users.id = group_members.user_id WHERE group_id = ? ORDER BY bot, users.name`, id);
/** Who made the group and the admins change who is in it. Everyone can leave. */
export const canEditGroup = (user: User, group: Group) => group.made_by === user.id || isStaff(user);
const publishGroup = (id: string) => publishTo(membersOf(id).filter((item) => !item.bot).map((item) => item.id), { type: "group", groupId: id });
const chatIn = (groupId: string, botId: string) => one<Chat>("SELECT * FROM chats WHERE group_id = ? AND user_id = ?", groupId, botId);
const chatsIn = (groupId: string) => all<Chat>("SELECT chats.* FROM chats JOIN group_members ON group_members.group_id = chats.group_id AND group_members.user_id = chats.user_id WHERE chats.group_id = ?", groupId);

function write(groupId: string, from: { id: string; name: string }, kind: Said["kind"], text: string, files: string[] = [], refs: ArtifactRef[] = [], id: string = newId()) {
  const added = run("INSERT OR IGNORE INTO group_messages (id, group_id, at, from_id, name, kind, text, files, refs) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", id, groupId, Date.now(), from.id, from.name, kind, text, JSON.stringify(files), JSON.stringify(refs)).changes;
  publishGroup(groupId);
  return added ? one<Said>("SELECT * FROM group_messages WHERE id = ?", id) : null;
}

const plain = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Who a text names with an @, or with `loose` also without it. */
function namedIn(text: string, members: Member[], loose: boolean) {
  let rest = text;
  // The longest name first, so "@Ads Bot Two" is not also "Ads Bot".
  return [...members].sort((a, b) => b.name.length - a.name.length).filter((item) => {
    const found = new RegExp(`${loose ? "(?<![\\p{L}\\p{N}])@?" : "@"}${plain(item.name)}(?![\\p{L}\\p{N}])`, "giu"), hit = found.test(rest);
    rest = rest.replace(found, " ");
    return hit;
  });
}
/** Someone who was let in while a bot is not shared with them must not get at it through the group. */
const shutOut = (bot: User, members: Member[]) => members.find((item) => !item.bot && item.active && !canUseBot(item, bot.id));

/** One message after the other for each bot, so nothing is told twice and the order stays right. */
const turns = new Map<string, Promise<unknown>>();
function give(group: Group, bot: Member, message: Said, from: Member, extra: string[], by?: string) {
  const key = `${group.id} ${bot.id}`, next = (turns.get(key) ?? Promise.resolve()).catch(() => {}).then(() => giveNow(group.id, bot.id, message, from, extra, by));
  turns.set(key, next);
  void next.catch(() => {}).then(() => { if (turns.get(key) === next) turns.delete(key); });
  return next;
}
const MISSED = 40_000;
/** Gives a message to one bot, with everything it missed. */
async function giveNow(groupId: string, botId: string, message: Said, from: Member, extra: string[], by?: string) {
  const group = getGroup(groupId), members = membersOf(groupId), bot = members.find((item) => item.id === botId);
  if (!group || !bot) return;
  const out = shutOut(bot, members);
  if (!bot.active) return void write(group.id, bot, "problem", `${bot.name} is turned off.`);
  if (out) return void write(group.id, bot, "problem", `${bot.name} cannot answer here, because it is not shared with ${out.name}.`);
  const missed = all<Said>("SELECT * FROM group_messages WHERE group_id = ? AND nr > ? AND nr < ? AND from_id <> ? AND kind = 'text' ORDER BY nr DESC", group.id, bot.told, message.nr, bot.id);
  const parcel = async (said: Said) => {
    const refs = (JSON.parse(said.refs) as ArtifactRef[]).flatMap((ref) => { const made = getArtifact(ref.id); return made ? [`Artifact "${made.title}" (id ${made.id})`] : []; }), by = getUser(said.from_id);
    const found = by ? await bring(by, bot, said.text, JSON.parse(said.files)).catch(() => ({ text: said.text, files: [] })) : { text: said.text, files: [] };
    return { ...found, refs };
  };
  // The newest first, until it is too much for one message. The bot is told when something is left out.
  const lines: string[] = [];
  let size = 0;
  for (const said of missed) {
    if ((size += said.text.length + 200) > MISSED && lines.length) { lines.unshift(`(${missed.length - lines.length} older messages are left out.)`); break; }
    const got = await parcel(said);
    lines.unshift(`${said.name}: ${[withFiles(got), ...got.refs].join("\n")}`);
  }
  const now = await parcel(message), others = members.filter((item) => item.id !== bot.id), names = (bots: boolean) => others.filter((item) => Boolean(item.bot) === bots).map((item) => item.name).join(", ");
  const chat = chatIn(group.id, bot.id) ?? newChat(bot, group.name, DEFAULT_MODEL, "medium");
  run("UPDATE chats SET group_id = ?, title = ? WHERE id = ?", group.id, group.name, chat.id);
  sendOrWait(bot, chat, now.text, now.files, [
    `This is the group chat "${group.name}" with ${names(false)}${names(true) ? ` and the bots ${names(true)}` : ""}. Koup posts your final answer there for everyone.${names(true) ? " Writing @ and the name of another bot in it asks that bot." : ""} The answer [SILENT] posts nothing.`,
    ...(lines.length ? [`Written in the group since your last turn:\n${lines.join("\n\n")}`] : []), ...now.refs, ...extra,
  ], from.bot ? undefined : from, from.bot ? { talk: { kind: "ask", bot: true, name: from.name, ...(by ? { by } : {}) } } : undefined);
  run("UPDATE group_members SET told = MAX(told, ?) WHERE group_id = ? AND user_id = ?", message.nr, group.id, bot.id);
}
const giveAll = (group: Group, bots: Member[], message: Said, from: Member, extra: string[] = [], by?: string) => { for (const bot of bots) void give(group, bot, message, from, extra, by).catch((error) => { console.error(`group ${group.id}: ${(error as Error).stack}`); write(group.id, bot, "problem", `${bot.name} did not get the message.`); }); };

/** From one bot to others. After a while without a person it waits until someone says "Go on". Returns whether it was given now. */
function pass(group: Group, bots: Member[], message: Said, from: Member, by?: string) {
  if (!bots.length) return true;
  const { talk, held } = getGroup(group.id)!;
  if (talk < TALK) { run("UPDATE groups SET talk = talk + 1 WHERE id = ?", group.id); giveAll(group, bots, message, from, [], by); return true; }
  run("UPDATE groups SET held = ? WHERE id = ?", JSON.stringify([...JSON.parse(held ?? "[]") as Held[], ...bots.map((bot): Held => ({ to: bot.id, nr: message.nr, ...(by ? { by } : {}) }))]), group.id);
  publishGroup(group.id);
  return false;
}
const forgetHeld = (groupId: string) => run("UPDATE groups SET talk = 0, held = NULL WHERE id = ?", groupId);
/** A person lets the bots go on talking to each other. */
export function goOn(group: Group, user: User) {
  const held = JSON.parse(getGroup(group.id)!.held ?? "[]") as Held[], members = membersOf(group.id);
  forgetHeld(group.id);
  if (!held.length) return publishGroup(group.id);
  write(group.id, user, "info", `${user.name} let the bots go on`);
  for (const { to, nr, by } of held) {
    const message = one<Said>("SELECT * FROM group_messages WHERE group_id = ? AND nr = ?", group.id, nr), from = members.find((item) => item.id === message?.from_id), bot = members.find((item) => item.id === to);
    if (message && from && bot) giveAll(group, [bot], message, from, [], by);
  }
}

/** `only` is for a button in an artifact, which talks to the bot that made it. */
export function postInGroup(group: Group, user: User, text: string, files: string[] = [], only?: User, extra: string[] = []) {
  forgetHeld(group.id);
  const members = membersOf(group.id), me = members.find((item) => item.id === user.id)!, bots = members.filter((item) => item.bot), message = write(group.id, user, "text", text, files)!, marked = namedIn(text, bots, false);
  const named = only ? bots.filter((item) => item.id === only.id) : /@(all|everyone)(?![\p{L}\p{N}])/iu.test(text) ? bots : marked.length ? marked : namedIn(text, bots, true);
  // Without a name it goes on with the bot this person spoke to last. A message to a person is not for a bot.
  const people = named.length || namedIn(text, members.filter((item) => !item.bot && item.id !== me.id), false).length;
  const asked = people ? named : bots.length === 1 ? bots : bots.filter((item) => item.id === me.last_bot);
  run("UPDATE group_members SET seen = ?, last_bot = COALESCE(?, last_bot) WHERE group_id = ? AND user_id = ?", message.at, asked[0]?.id ?? null, group.id, user.id);
  giveAll(group, asked, message, me, extra);
  return { asked: asked.length, bots: bots.length, toPerson: Boolean(people && !named.length) };
}

/** Called at the end of every answer in the chat of a bot with a group, before the run is marked as done. */
grouped.ended = (user, live, chat, status, error, text, id) => {
  const group = getGroup(chat.group_id!), members = group ? membersOf(group.id) : [], bot = members.find((item) => item.id === user.id);
  if (!group || !bot) return;
  // The bot that waits for this answer hears it too, also when it went wrong.
  const others = members.filter((item) => item.bot && item.id !== bot.id), asker = others.filter((item) => item.id === live.input?.talk?.by);
  if (status === "cancelled") return;
  const said = text.trim().replace(/\s*\[SILENT\]$/i, "").trim(), refs = madeSince(chat.id, live.startedAt), failed = status !== "completed";
  if (!failed && !said && !refs.length) return;
  // After a restart Koup can hear of the same end twice.
  const message = failed ? write(group.id, bot, "problem", `${bot.name} could not finish.${error ? ` ${error}` : ""}`, [], [], `run/${id}`) : write(group.id, bot, "text", said, filesIn(said), refs, `run/${id}`);
  if (message) pass(group, [...new Set([...asker, ...failed ? [] : namedIn(said, others, false)])], message, bot);
};

/** A bot that asks another bot of its group with the tool `messages`. The answer goes to the group, and to the bot that waits for it. */
askInGroup.ask = (from, to, text, wants, files) => {
  const group = getGroup(from.chat!.group_id!), members = group ? membersOf(group.id) : [], me = members.find((item) => item.id === from.user.id), bot = members.find((item) => item.id === to.id);
  if (!group || !me || !bot) return null;
  const message = write(group.id, me, "text", namedIn(text, [bot], false).length ? text : `@${bot.name} ${text}`, [...new Set([...files, ...filesIn(text)])])!;
  if (!pass(group, [bot], message, me, wants ? me.id : undefined)) return `Your message is in the group. The bots wrote ${TALK} messages to each other without a person, so ${bot.name} gets it when someone in the group says "Go on".`;
  return `Everyone sees your message to ${bot.name} in the group now. The answer comes into the group${wants ? " and into this chat by itself" : ""}.`;
};

export async function stopGroup(group: Group) {
  forgetHeld(group.id); publishGroup(group.id);
  for (const chat of chatsIn(group.id)) { dropWaiting(chat.id); const bot = getUser(chat.user_id); if (bot) await stopRun(bot, chat.id); }
}

export function newGroup(user: User, name: string, people: string[], bots: string[]) {
  const id = newId();
  // Both or nothing, so a refused bot leaves no empty group behind.
  db.transaction(() => { run("INSERT INTO groups (id, name, made_by, created_at) VALUES (?, ?, ?, ?)", id, name, user.id, Date.now()); setMembers(user, getGroup(id)!, [...new Set([user.id, ...people])], bots); })();
  audit(user.id, "group_made", { id, name });
  return id;
}
export function setMembers(by: User, group: Group, people: string[], bots: string[]) {
  const before = membersOf(group.id), next = new Set([...people, ...bots]), fresh = [...next].filter((id) => !before.some((item) => item.id === id));
  for (const id of people) if (getBot(id) || !getUser(id)) throw new HermesError("Person not found.", 404);
  for (const id of bots) {
    const bot = getBot(id);
    if (!bot || (fresh.includes(id) && !canUseBot(by, id))) throw new HermesError("Bot not found.", 404);
    // Who was already together here stays as it is, so a group can always be changed.
    const out = people.map((one) => getUser(one)!).find((item) => (fresh.includes(id) || fresh.includes(item.id)) && !canUseBot(item, id));
    if (out) throw new HermesError(`${bot.name} is not shared with ${out.name}. Share it first, or leave one of them out.`, 400);
  }
  for (const item of before) if (!next.has(item.id)) run("DELETE FROM group_members WHERE group_id = ? AND user_id = ?", group.id, item.id);
  for (const id of fresh) run("INSERT INTO group_members (group_id, user_id) VALUES (?, ?)", group.id, id);
  const names = (rows: string[]) => rows.map((id) => getUser(id)!.name).join(", "), left = before.filter((item) => !next.has(item.id)).map((item) => item.id);
  if (before.length && fresh.length) write(group.id, by, "info", `${by.name} added ${names(fresh)}`);
  if (left.length) write(group.id, by, "info", left.length === 1 && left[0] === by.id ? `${by.name} left` : `${by.name} removed ${names(left)}`);
  publishTo([...new Set([...before.map((item) => item.id), ...next])], { type: "group", groupId: group.id });
}
export async function deleteGroup(group: Group) {
  await stopGroup(group);
  for (let i = 0; i < 50 && chatsIn(group.id).some((chat) => liveRuns.has(chat.id)); i++) await Bun.sleep(200);
  const chats = all<Chat>("SELECT * FROM chats WHERE group_id = ?", group.id), members = membersOf(group.id), people = members.map((item) => item.id), readers = members.filter((item) => !item.bot).map((item) => item.id);
  if (chats.some((chat) => liveRuns.has(chat.id))) throw new HermesError("A bot is still working here. Try again in a minute.", 409);
  for (const chat of chats) try { await hermes(getUser(chat.user_id)!, `/api/sessions/${chat.id}`, { method: "DELETE" }); } catch (error) { if (!(error instanceof HermesError && error.status === 404)) throw error; }
  // What was made here stays with the people who could see it, and nobody else gets it.
  const keeper = readers.find((id) => id === group.made_by) ?? readers[0];
  for (const chat of chats) for (const { id } of all<{ id: string }>("SELECT id FROM artifacts WHERE chat_id = ?", chat.id)) {
    run("UPDATE artifacts SET person_id = ? WHERE id = ?", keeper ?? null, id);
    for (const reader of readers) if (reader !== keeper) run("INSERT OR IGNORE INTO artifact_people (artifact_id, user_id, can_edit, at) VALUES (?, ?, 0, ?)", id, reader, Date.now());
  }
  run("DELETE FROM chats WHERE group_id = ?", group.id); run("DELETE FROM groups WHERE id = ?", group.id);
  publishTo(people, { type: "group", groupId: group.id });
}
/** The groups in which this person is the only one. */
export const aloneIn = (user: User) => all<Group>("SELECT * FROM groups WHERE id IN (SELECT group_id FROM group_members WHERE user_id = ?)", user.id).filter((group) => membersOf(group.id).every((item) => item.bot || item.id === user.id));

const cardsIn = (chatId: string) => notesOf(chatId).filter((note) => ["confirm", "add_app", "new_bot"].includes(note.kind));
/** One group as its page shows it. */
export function viewGroup(user: User, group: Group) {
  const members = membersOf(group.id), chats = chatsIn(group.id), said = all<Said>("SELECT * FROM group_messages WHERE group_id = ? ORDER BY nr", group.id);
  run("UPDATE group_members SET seen = ? WHERE group_id = ? AND user_id = ?", Math.max(Date.now(), said.at(-1)?.at ?? 0), group.id, user.id);
  const items = [...said.map((row) => ({ id: row.id, at: row.at, from: row.from_id, name: row.name, kind: row.kind as string, text: row.text, files: JSON.parse(row.files) as string[], artifacts: JSON.parse(row.refs) as ArtifactRef[] })),
    ...chats.flatMap((chat) => cardsIn(chat.id).map((note) => ({ id: note.id, at: note.created_at, from: chat.user_id, name: "", kind: note.kind, data: JSON.parse(note.data) })))].sort((a, b) => a.at - b.at);
  return { id: group.id, name: group.name, mine: canEditGroup(user, group), held: Boolean(getGroup(group.id)?.held), items, refs: [...new Set(said.flatMap((row) => (JSON.parse(row.refs) as ArtifactRef[]).map((ref) => ref.id)))],
    members: members.map((item) => ({ id: item.id, name: item.name, bot: Boolean(item.bot), on: Boolean(item.active), face: item.bot ? faceOf(item) : undefined })),
    live: chats.flatMap((chat) => { const live = liveRuns.get(chat.id); return live ? [{ chatId: chat.id, bot: chat.user_id, text: live.text, steps: live.steps, state: live.state }] : []; }) };
}
/** The groups for the list on the left. */
export const groupRows = (user: User) => all<Group & { seen: number }>("SELECT groups.*, seen FROM groups JOIN group_members ON group_id = groups.id WHERE user_id = ?", user.id).map((group) => {
  const members = membersOf(group.id), chats = chatsIn(group.id), last = one<Said>("SELECT * FROM group_messages WHERE group_id = ? ORDER BY nr DESC LIMIT 1", group.id);
  const need = chats.some((chat) => cardsIn(chat.id).some((note) => JSON.parse(note.data).status === "waiting")), text = last && previewOf(last.text);
  return { id: group.id, name: group.name, state: need || group.held ? "need" : chats.some((chat) => liveRuns.has(chat.id)) ? "work" : "idle", at: last?.at ?? group.created_at, unread: Boolean(last && last.at > group.seen && last.from_id !== user.id),
    preview: !last ? "" : last.kind !== "text" || last.from_id === user.id ? text! : `${last.name}: ${text || "a file"}`, faces: members.filter((item) => item.bot).slice(0, 2).map((item) => faceOf(item)), people: members.filter((item) => !item.bot).length };
}).sort((a, b) => b.at - a.at);
/** A file someone in the group posted. Only what stands in a message can be opened, not their other files. */
export function groupFile(group: Group, from: string, path: string) {
  const posted = all<Said>("SELECT files FROM group_messages WHERE group_id = ? AND from_id = ?", group.id, from).some((row) => (JSON.parse(row.files) as string[]).includes(path));
  return posted ? getUser(from) : null;
}
export const myGroup = (user: User, id: string) => { const group = getGroup(id); if (!group || !inGroup(user.id, id)) throw new HermesError("Group not found.", 404); return group; };
