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
  color TEXT NOT NULL DEFAULT 'green', dark INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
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
CREATE TABLE IF NOT EXISTS skills_off (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, PRIMARY KEY (user_id, name));
-- The chats and artifacts each person keeps at the top.
CREATE TABLE IF NOT EXISTS pins (user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, item_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id, item_id));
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

export type User = {
  id: string; email: string; name: string; role: "owner" | "user"; password_hash: string; profile: string; mcp_token: string;
  active: number; color: string; dark: number; shade: string; face: string; style: string; created_at: number;
};
export type Chat = { id: string; user_id: string; title: string; model: string; effort: string; unread: number; created_at: number; updated_at: number; person_id: string | null };
export type Note = { id: string; chat_id: string; kind: string; data: string; agent_text: string | null; told_agent: number; source: string | null; created_at: number };
export type Mcp = { id: string; owner_id: string | null; name: string; url: string; uploads: number; secret: string | null; status: string; created_at: number };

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
