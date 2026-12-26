import { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";

mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
const file = join(config.dataDir, "koup.db");
export const db = new Database(file, { create: true, strict: true });
chmodSync(file, 0o600);
db.exec(`
PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner','user')),
  password_hash TEXT NOT NULL, profile TEXT NOT NULL UNIQUE, mcp_token TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1,
  color TEXT NOT NULL DEFAULT 'blue', dark INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users(role) WHERE role = 'owner';
CREATE TABLE IF NOT EXISTS logins (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, model TEXT NOT NULL, effort TEXT NOT NULL,
  unread INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, status TEXT NOT NULL, error TEXT, started_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS schedules (job_id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT, name TEXT NOT NULL);
-- Things Koup adds to a chat itself: schedule results, confirm cards and their outcome.
CREATE TABLE IF NOT EXISTS delivered (source TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, kind TEXT NOT NULL, data TEXT NOT NULL, agent_text TEXT,
  told_agent INTEGER NOT NULL DEFAULT 0, source TEXT UNIQUE, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mcps (
  id TEXT PRIMARY KEY, owner_id TEXT REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, url TEXT NOT NULL, uploads INTEGER NOT NULL DEFAULT 0,
  secret TEXT, status TEXT NOT NULL DEFAULT 'connected', created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS mcp_access (
  mcp_id TEXT NOT NULL REFERENCES mcps(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_use INTEGER NOT NULL DEFAULT 0, can_change INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (mcp_id, user_id));
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
  title TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS artifact_versions (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, version INTEGER NOT NULL, body BLOB NOT NULL, chat_id TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, version));
-- Small pictures of artifacts for the cards, one for each set of colours. They can always be made again.
CREATE TABLE IF NOT EXISTS artifact_pictures (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, version INTEGER NOT NULL, look TEXT NOT NULL, picture BLOB NOT NULL, made_at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, version, look));
-- What the person typed into an artifact. "was" is what the page itself had there.
CREATE TABLE IF NOT EXISTS artifact_saved (
  artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id) ON DELETE CASCADE, saved TEXT NOT NULL, was TEXT NOT NULL, told_agent INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
-- What a button inside an artifact sent to the agent.
CREATE TABLE IF NOT EXISTS artifact_messages (
  id TEXT PRIMARY KEY, artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT, told_agent INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tools_off (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tool TEXT NOT NULL, PRIMARY KEY (user_id, tool));
-- A bot is a row in users that cannot log in, plus its job here.
CREATE TABLE IF NOT EXISTS bots (user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, job TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS bot_people (bot_id TEXT NOT NULL REFERENCES bots(user_id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY (bot_id, user_id));
CREATE TABLE IF NOT EXISTS chat_seen (chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, at INTEGER NOT NULL, PRIMARY KEY (chat_id, user_id));
-- Every version of the skills people made. A shared skill points to the version the others have.
CREATE TABLE IF NOT EXISTS skill_versions (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, version INTEGER NOT NULL, files TEXT NOT NULL, note TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, name, version));
CREATE TABLE IF NOT EXISTS shared_skills (name TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, everyone INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS skill_people (name TEXT NOT NULL REFERENCES shared_skills(name) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (name, user_id));
-- The one chat each person has with each agent. With "fresh" they started over: the next message makes a new one, and the old one stays under Other chats.
CREATE TABLE IF NOT EXISTS main_chats (
  agent_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, person_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, fresh INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent_id, person_id));
-- What bots write to other bots and to people. "person_id" is who the bot worked for, empty in a schedule. "from_chat" gets the answer.
CREATE TABLE IF NOT EXISTS bot_messages (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('bot','person')), from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, to_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  person_id TEXT REFERENCES users(id) ON DELETE CASCADE, from_chat TEXT REFERENCES chats(id) ON DELETE SET NULL, to_chat TEXT REFERENCES chats(id) ON DELETE SET NULL,
  text TEXT NOT NULL, wants INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'sent', reply TEXT, reply_at INTEGER);
-- Other chats that show a card too, because the bot that made it worked for a chat there.
CREATE TABLE IF NOT EXISTS note_places (note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, PRIMARY KEY (note_id, chat_id));
CREATE INDEX IF NOT EXISTS note_places_chat ON note_places (chat_id);
-- Group chats of people and shared bots. "told" is the last message a bot got, "seen" is when a person looked last, "last_bot" is the bot they spoke to last. "talk" is how often bots handed on to each other since a person wrote, "held" is what waits because of that.
CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, made_by TEXT REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, talk INTEGER NOT NULL DEFAULT 0, held TEXT);
CREATE TABLE IF NOT EXISTS group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, told INTEGER NOT NULL DEFAULT 0, seen INTEGER NOT NULL DEFAULT 0, last_bot TEXT,
  PRIMARY KEY (group_id, user_id));
-- The name is kept as it was, so the messages of someone who is gone can still be read.
CREATE TABLE IF NOT EXISTS group_messages (
  nr INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, at INTEGER NOT NULL, from_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
  text TEXT NOT NULL, files TEXT NOT NULL DEFAULT '[]', refs TEXT NOT NULL DEFAULT '[]');
CREATE INDEX IF NOT EXISTS group_messages_of ON group_messages(group_id, nr);
-- When each bot looks after its job by itself, and the chat it does that in. "every" is in minutes, 0 is off.
CREATE TABLE IF NOT EXISTS care (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, every INTEGER NOT NULL DEFAULT 0, next_at INTEGER, last_at INTEGER, last TEXT, chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL);
-- What does not work right now, such as a schedule that failed. It goes away when it works again. "count" is how often it was seen, "told" is 1 when a person heard of it.
CREATE TABLE IF NOT EXISTS troubles (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, text TEXT NOT NULL, at INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 1, told INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS bot_messages_to ON bot_messages(to_chat, at);
CREATE TABLE IF NOT EXISTS skills_off (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY (user_id, name));
-- The chats and artifacts each person keeps at the top.
CREATE TABLE IF NOT EXISTS pins (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
-- Artifacts shared with single people, also when they cannot use the agent that made them.
CREATE TABLE IF NOT EXISTS artifact_people (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, can_edit INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, user_id));
-- The newest version each agent has read or made, so nobody overwrites what someone else changed.
CREATE TABLE IF NOT EXISTS artifact_read (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, version INTEGER NOT NULL, PRIMARY KEY (artifact_id, user_id));
-- A chat that is about an artifact from elsewhere, and the suggestion that was clicked there.
CREATE TABLE IF NOT EXISTS chat_artifacts (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, item TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL,
  PRIMARY KEY (chat_id, artifact_id, item));
-- New names of an artifact. Everything else that was done is in its versions and in "changes".
CREATE TABLE IF NOT EXISTS artifact_names (artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, at INTEGER NOT NULL, person TEXT NOT NULL, title TEXT NOT NULL);
-- How far each suggestion in an artifact is. Only Koup writes this, never an agent.
CREATE TABLE IF NOT EXISTS artifact_items (
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE, item TEXT NOT NULL, status TEXT NOT NULL, person TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', chat_id TEXT, at INTEGER NOT NULL,
  PRIMARY KEY (artifact_id, item));
-- Every change in an app: who asked, which agent, who said yes and what came out. Names are kept as they were.
CREATE TABLE IF NOT EXISTS changes (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, done_at INTEGER, user_id TEXT NOT NULL, agent TEXT NOT NULL, asked TEXT NOT NULL, approved TEXT, mcp_id TEXT NOT NULL, app TEXT NOT NULL, meta INTEGER NOT NULL DEFAULT 0,
  tool TEXT NOT NULL, action TEXT NOT NULL, client TEXT, target TEXT, what TEXT NOT NULL, args TEXT NOT NULL, status TEXT NOT NULL, result TEXT, chat_id TEXT, artifact_id TEXT, item TEXT);
CREATE INDEX IF NOT EXISTS changes_at ON changes(at);
-- What a person or an agent may do in Meta. Without a row: nothing.
CREATE TABLE IF NOT EXISTS meta_rules (
  mcp_id TEXT NOT NULL REFERENCES mcps(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, actions TEXT NOT NULL, max_budget REAL, accounts TEXT, PRIMARY KEY (mcp_id, user_id));
-- The daily budgets set through Koup, in the units Meta uses. They count for whoever set them last.
CREATE TABLE IF NOT EXISTS meta_budgets (
  mcp_id TEXT NOT NULL REFERENCES mcps(id) ON DELETE CASCADE, entity_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, daily REAL NOT NULL, PRIMARY KEY (mcp_id, entity_id));
-- Tokens for each day and chat. Hermes forgets them with the chat, so Koup keeps its own copy.
CREATE TABLE IF NOT EXISTS token_days (
  day TEXT NOT NULL, user_id TEXT NOT NULL, session_id TEXT NOT NULL, kind TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, calls INTEGER NOT NULL,
  PRIMARY KEY (user_id, session_id, day, model));
-- A person's own computer that shows its Claude Code and Codex sessions here. Only the person sees them.
-- kinds is what is connected, save_from the moment from which sessions are saved (0: the old ones too). Without a token it is disconnected, and only what was saved is left.
CREATE TABLE IF NOT EXISTS computers (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, machine TEXT NOT NULL, name TEXT NOT NULL,
  token_hash TEXT UNIQUE, kinds TEXT NOT NULL DEFAULT '[]', save INTEGER NOT NULL DEFAULT 1, save_from INTEGER NOT NULL, seen_at INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (user_id, machine));
CREATE TABLE IF NOT EXISTS connect_codes (code_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, old INTEGER NOT NULL, expires_at INTEGER NOT NULL);
-- pos is how far the file on the computer was read, n how many lines of it are saved. A hidden one was deleted here and does not come back.
CREATE TABLE IF NOT EXISTS code_sessions (id TEXT PRIMARY KEY, computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, ref TEXT NOT NULL,
  title TEXT NOT NULL, folder TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, pos INTEGER NOT NULL DEFAULT 0, n INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0, UNIQUE (computer_id, kind, ref));
CREATE INDEX IF NOT EXISTS code_sessions_of ON code_sessions(user_id, at);
CREATE TABLE IF NOT EXISTS code_items (session_id TEXT NOT NULL REFERENCES code_sessions(id) ON DELETE CASCADE, n INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (session_id, n)) WITHOUT ROWID;
-- The names of deleted people, so the lists of uploads and tokens still say who it was.
CREATE TABLE IF NOT EXISTS gone (id TEXT PRIMARY KEY, name TEXT NOT NULL);
-- Choices for the whole of Koup.
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, user_id TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
`);
// Added later: which dark background a person picked.
if (!(db.query("PRAGMA table_info(users)").all() as { name: string }[]).some((column) => column.name === "shade")) db.exec("ALTER TABLE users ADD COLUMN shade TEXT NOT NULL DEFAULT 'charcoal'");
// Added later: how a person's agent or a bot looks, and how someone's own agent talks.
for (const column of ["face", "style"]) if (!(db.query("PRAGMA table_info(users)").all() as { name: string }[]).some((item) => item.name === column)) db.exec(`ALTER TABLE users ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
// Added later: whose chat with a bot this is. Empty for a person's own chats and for a bot's task chats.
for (const table of ["chats", "artifacts"]) if (!(db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((column) => column.name === "person_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN person_id TEXT`);

// Added later: the message a run was started with, kept until it is answered, so it can be sent again and is never lost.
if (!(db.query("PRAGMA table_info(runs)").all() as { name: string }[]).some((column) => column.name === "send")) db.exec("ALTER TABLE runs ADD COLUMN send TEXT");

// Added later: who made each version of an artifact, the chat and the person a message from an artifact belongs to, the main switch of Meta,
// whether a person is an admin, who made an agent (empty: the owner), what an agent is in a few words, and the start of the newest answer in a chat.
for (const [table, column, kind] of [["artifact_versions", "by_id", "TEXT"], ["artifact_messages", "chat_id", "TEXT"], ["artifact_messages", "user_id", "TEXT"], ["mcps", "off", "INTEGER NOT NULL DEFAULT 0"], ["mcps", "worked", "INTEGER NOT NULL DEFAULT 0"], ["artifact_versions", "what", "TEXT"], ["artifact_versions", "asked", "TEXT"], ["users", "cpu", "REAL"], ["users", "ram", "REAL"], ["users", "admin", "INTEGER NOT NULL DEFAULT 0"], ["bots", "made_by", "TEXT"], ["bots", "label", "TEXT NOT NULL DEFAULT ''"], ["chats", "preview", "TEXT NOT NULL DEFAULT ''"], ["chats", "group_id", "TEXT"], ["groups", "talk", "INTEGER NOT NULL DEFAULT 0"], ["groups", "held", "TEXT"], ["users", "paused", "TEXT"], ["meta_rules", "auto", "INTEGER NOT NULL DEFAULT 0"]] as const)
  if (!(db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((item) => item.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${kind}`);
db.exec(`CREATE INDEX IF NOT EXISTS chats_of ON chats(user_id); CREATE INDEX IF NOT EXISTS chats_group ON chats(group_id); CREATE INDEX IF NOT EXISTS runs_chat ON runs(chat_id, started_at); CREATE INDEX IF NOT EXISTS notes_chat ON notes(chat_id, created_at);
  CREATE INDEX IF NOT EXISTS artifacts_of ON artifacts(user_id); CREATE INDEX IF NOT EXISTS artifacts_chat ON artifacts(chat_id)`);

// Koup's own colour was green and is blue now. Once, everyone who has the old one gets the new one. Nobody can tell who had chosen green, and they can choose it again.
if ((db.query("PRAGMA user_version").get() as { user_version: number }).user_version < 1) db.exec("UPDATE users SET color = 'blue' WHERE color = 'green'; PRAGMA user_version = 1");

export type User = {
  id: string; email: string; name: string; role: "owner" | "user"; password_hash: string; profile: string; mcp_token: string;
  active: number; /** Only for people with the role "user". */ admin: number; color: string; dark: number; shade: string; face: string; style: string; /** Own limits for the terminal. Empty: the same as everyone. */ cpu: number | null; ram: number | null; /** The schedules Koup paused when this account was turned off. */ paused: string | null; created_at: number;
};
export type Chat = { id: string; user_id: string; title: string; model: string; effort: string; unread: number; created_at: number; updated_at: number; person_id: string | null; preview: string; /** The group a bot answers here for. */ group_id: string | null };
export type Note = { id: string; chat_id: string; kind: string; data: string; agent_text: string | null; told_agent: number; source: string | null; created_at: number };
export type Mcp = { id: string; owner_id: string | null; name: string; url: string; uploads: number; secret: string | null; status: string; created_at: number; off: number };

type Value = string | number | null | Uint8Array;
export const one = <T>(sql: string, ...values: Value[]) => db.query(sql).get(...values) as T | null;
export const all = <T>(sql: string, ...values: Value[]) => db.query(sql).all(...values) as T[];
export const run = (sql: string, ...values: Value[]) => db.query(sql).run(...values);
export const newId = () => crypto.randomUUID();
export const audit = (userId: string, action: string, detail: unknown) =>
  run("INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)", Date.now(), userId, action, JSON.stringify(detail));

const keyFile = join(config.dataDir, "secret.key");
if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32), { mode: 0o600, flag: "wx" });
const key = readFileSync(keyFile);

export function seal(value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}
export function unseal<T>(value: string | null): T | null {
  if (!value) return null;
  const raw = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
}
