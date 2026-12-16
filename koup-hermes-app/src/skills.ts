import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { isMap, parseDocument } from "yaml";
import { all, db, one, run, type User } from "./db.ts";
import { HermesError, OWNER_LINKS, profileDir } from "./hermes.ts";
import { listSkills } from "./models.ts";

/** Who a skill comes from: the person themselves, the company, which shared it, Hermes, or Koup. */
export type By = "you" | "company" | "hermes" | "koup";
type Found = { name: string; description: string; category: string; dir: string; by: By };
/** Path inside the skill, then its content in base64 and whether it can be started as a program. */
type Files = Record<string, [string, 0 | 1]>;
type Version = { version: number; files: string; note: string; created_at: number };
type Shared = { name: string; owner_id: string; everyone: number; version: number };
const wrong = (text: string, status = 400) => new HermesError(text, status);

const localRoot = (user: User) => join(profileDir(user), "skills");
/** The shared skills of one person. Hermes reads this folder beside the person's own skills. */
export const sharedRoot = (user: User) => join(profileDir(user), "koup-shared");

const SPLIT = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
/** A skill file starts with a short head (name, description), then comes the text. */
export function splitSkill(text: string) {
  const match = text.match(SPLIT), head = parseDocument(match?.[1] ?? "");
  const value = (key: string) => isMap(head.contents) ? String(head.get(key) ?? "").trim() : "";
  return { head, name: value("name"), description: value("description"), body: match ? text.slice(match[0].length).trim() : text.trim() };
}
export function joinSkill(text: string, change: { name?: string; description?: string; body?: string }) {
  const { head, body } = splitSkill(text);
  if (!isMap(head.contents)) head.contents = head.createNode({}) as never;
  for (const key of ["name", "description"] as const) if (change[key] !== undefined) head.set(key, change[key]);
  return `---\n${head.toString().trim()}\n---\n\n${(change.body ?? body).trim()}\n`;
}

function scan(root: string, dir = root): { dir: string; name: string; description: string }[] {
  if (!existsSync(dir)) return [];
  if (existsSync(join(dir, "SKILL.md"))) { const { name, description } = splitSkill(readFileSync(join(dir, "SKILL.md"), "utf8")); return [{ dir, name: name || basename(dir), description }]; }
  return readdirSync(dir, { withFileTypes: true }).filter((item) => item.isDirectory() && !item.name.startsWith(".")).flatMap((item) => scan(root, join(dir, item.name)));
}
/** All skill files of a person. Their own skill comes first when a shared one has the same name, as in Hermes. */
function onDisk(user: User): Found[] {
  const root = localRoot(user), list = join(root, ".bundled_manifest"), from = new Set(existsSync(list) ? readFileSync(list, "utf8").split("\n").map((line) => line.split(":")[0]!.trim()) : []);
  const mine = scan(root).map((skill): Found => ({ ...skill, category: relative(root, dirname(skill.dir)).split("/")[0] ?? "", by: skill.name === "koup-artifacts" ? "koup" : from.has(skill.name) || from.has(basename(skill.dir)) ? "hermes" : "you" }));
  return [...mine, ...scan(sharedRoot(user)).filter((skill) => !mine.some((item) => item.name === skill.name)).map((skill): Found => ({ ...skill, category: "", by: "company" }))];
}
const find = (user: User, name: string) => onDisk(user).find((skill) => skill.name === name);

function readFiles(dir: string) {
  const files: Files = {};
  let size = 0;
  const walk = (folder: string) => { for (const item of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, item.name);
    if (item.isDirectory()) { if (!["__pycache__", "node_modules", ".git"].includes(item.name)) walk(path); }
    else if (item.isFile()) { const body = readFileSync(path); if ((size += body.length) > 20_000_000) throw wrong("This skill is bigger than 20 MB, so Koup cannot keep versions of it."); files[relative(dir, path)] = [body.toString("base64"), lstatSync(path).mode & 0o100 ? 1 : 0]; }
  } };
  walk(dir);
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a < b ? -1 : 1));
}
function unlock(path: string) { if (!lstatSync(path).isDirectory()) return; chmodSync(path, 0o700); for (const item of readdirSync(path)) unlock(join(path, item)); }
function remove(dir: string) { if (existsSync(dir)) { unlock(dir); rmSync(dir, { recursive: true }); } }
/** Replaces a whole skill at once, so Hermes never sees half of it. */
function writeFiles(dir: string, files: Files, locked = false) {
  const temp = `${dir}.new`, old = `${dir}.old`;
  remove(temp); remove(old);
  for (const [path, [body, program]] of Object.entries(files)) { const to = join(temp, path); mkdirSync(dirname(to), { recursive: true, mode: 0o700 }); writeFileSync(to, Buffer.from(body, "base64"), { mode: locked ? program ? 0o500 : 0o400 : program ? 0o700 : 0o600 }); }
  if (existsSync(dir)) { unlock(dir); renameSync(dir, old); }
  renameSync(temp, dir);
  remove(old);
  // A shared skill cannot be changed by the agent that got it.
  if (locked) { const lock = (folder: string) => { for (const item of readdirSync(folder, { withFileTypes: true })) if (item.isDirectory()) lock(join(folder, item.name)); chmodSync(folder, 0o500); }; lock(dir); }
}
const textOf = (files: Files, path = "SKILL.md") => files[path] ? Buffer.from(files[path][0], "base64").toString("utf8") : "";

const versions = (ownerId: string, name: string) => all<Version>("SELECT version, files, note, created_at FROM skill_versions WHERE owner_id = ? AND name = ? ORDER BY version DESC", ownerId, name);
/** Keeps what is on the disk as a new version, if it is different from the last one. */
function record(user: User, name: string, dir: string, note: string) {
  const last = versions(user.id, name)[0], files = JSON.stringify(readFiles(dir));
  if (last?.files === files) return last.version;
  run("INSERT INTO skill_versions (owner_id, name, version, files, note, created_at) VALUES (?, ?, ?, ?, ?, ?)", user.id, name, (last?.version ?? 0) + 1, files, last ? note : "First version", Date.now());
  return (last?.version ?? 0) + 1;
}

const sharedRow = (name: string) => one<Shared>("SELECT * FROM shared_skills WHERE name = ?", name);
const sharedFiles = (shared: Shared) => one<{ files: string }>("SELECT files FROM skill_versions WHERE owner_id = ? AND name = ? AND version = ?", shared.owner_id, shared.name, shared.version)!.files;
const sharedWith = (user: User) => all<Shared>("SELECT * FROM shared_skills WHERE owner_id <> ?1 AND (everyone = 1 OR EXISTS (SELECT 1 FROM skill_people WHERE skill_people.name = shared_skills.name AND user_id = ?1))", user.id);
/** Puts the pushed version of each skill that is shared with this person into their folder, and takes the others away. */
export function syncShared(user: User) {
  const root = sharedRoot(user), given = sharedWith(user);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  for (const item of readdirSync(root)) if (!given.some((shared) => shared.name === item)) remove(join(root, item));
  for (const shared of given) { const dir = join(root, shared.name), files = sharedFiles(shared); if (!existsSync(dir) || JSON.stringify(readFiles(dir)) !== files) writeFiles(dir, JSON.parse(files), true); }
}
export const skillsOff = (user: User) => all<{ name: string }>("SELECT name FROM skills_off WHERE user_id = ? ORDER BY name", user.id).map((row) => row.name);

const receivers = (shared: Shared) => all<User>("SELECT * FROM users WHERE id <> ?1 AND (?2 = 1 OR id IN (SELECT user_id FROM skill_people WHERE name = ?3))", shared.owner_id, shared.everyone, shared.name);
const changed = (shared: Shared, dir: string) => JSON.stringify(readFiles(dir)) !== sharedFiles(shared);

export async function skillRows(user: User) {
  // Hermes leaves out skills that do not work on this computer, and the ones that are off.
  const disk = onDisk(user), off = new Set(skillsOff(user)), live = await listSkills(user), rows = new Map(live.map((skill) => [skill.name, skill]));
  for (const skill of disk) if (off.has(skill.name) && !rows.has(skill.name)) rows.set(skill.name, skill);
  return [...rows.values()].map(({ name, description }) => {
    const found = disk.find((skill) => skill.name === name), shared = found?.by === "you" ? sharedRow(name) : null, mine = shared?.owner_id === user.id ? shared : null;
    return { name, description, category: found?.category ?? "", by: found?.by ?? "hermes" as By, on: !off.has(name), everyone: Boolean(mine?.everyone), shared: mine ? receivers(mine).length : 0, changed: Boolean(mine && changed(mine, found!.dir)) };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

const need = (user: User, name: string) => { const found = find(user, name); if (!found) throw wrong("Skill not found.", 404); return found; };
const needOwn = (user: User, name: string) => { const found = need(user, name); if (found.by !== "you") throw wrong("You can only change your own skills. Make your own copy of this one first.", 403); return found; };
const showFiles = (files: Files) => Object.entries(files).filter(([path]) => path !== "SKILL.md").map(([path, [body]]) => ({ path, size: Math.floor(body.length * 3 / 4) }));

export function skillView(user: User, name: string) {
  const found = need(user, name);
  // What the agent itself changed in a chat becomes a version here too.
  if (found.by === "you") record(user, name, found.dir, "Changed by your agent");
  const files = readFiles(found.dir), { description, body } = splitSkill(textOf(files)), shared = sharedRow(name), mine = found.by === "you" && shared?.owner_id === user.id ? shared : null;
  const before = mine && changed(mine, found.dir) ? JSON.parse(sharedFiles(mine)) as Files : null;
  return {
    name, description, body, text: textOf(files), by: found.by, on: !skillsOff(user).includes(name), files: showFiles(files),
    version: found.by === "you" ? versions(user.id, name)[0]!.version : found.by === "company" ? shared!.version : null,
    versions: found.by === "you" ? versions(user.id, name).map(({ version, note, created_at }) => ({ version, note, at: created_at })) : [],
    shared: mine && { version: mine.version, everyone: Boolean(mine.everyone), people: receivers(mine).map((person) => ({ id: person.id, name: person.name, hidden: hides(person, name) })) },
    pending: before && { text: textOf(before), now: textOf(files), files: [...new Set([...Object.keys(before), ...Object.keys(files)])].filter((path) => path !== "SKILL.md" && before[path]?.[0] !== files[path]?.[0]) },
  };
}
/** One file of a skill, now or in an older version. */
export function skillFile(user: User, name: string, path: string, version?: number) {
  const found = need(user, name), row = version ? versions(user.id, name).find((item) => item.version === version) : null;
  if (version && !row) throw wrong("Version not found.", 404);
  const files: Files = row ? JSON.parse(row.files) : readFiles(found.dir);
  if (!Object.hasOwn(files, path)) throw wrong("File not found.", 404);
  const body = Buffer.from(files[path]![0], "base64");
  return { text: body.includes(0) ? null : body.toString("utf8") };
}

export function editSkill(user: User, name: string, change: { description: string; body: string }) {
  const { dir } = needOwn(user, name), file = join(dir, "SKILL.md");
  record(user, name, dir, "Changed by your agent");
  const files = readFiles(dir);
  files["SKILL.md"] = [Buffer.from(joinSkill(readFileSync(file, "utf8"), change)).toString("base64"), 0];
  writeFiles(dir, files);
  record(user, name, dir, "Changed by you");
}
export function backTo(user: User, name: string, version: number) {
  const { dir } = needOwn(user, name);
  record(user, name, dir, "Changed by your agent");
  const row = versions(user.id, name).find((item) => item.version === version);
  if (!row) throw wrong("Version not found.", 404);
  writeFiles(dir, JSON.parse(row.files));
  record(user, name, dir, `Back to version ${version}`);
}
const slug = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
function place(user: User, name: string, files: Files, note: string) {
  const dir = join(localRoot(user), "my-skills", name);
  if (existsSync(dir) || find(user, name)) throw wrong("There is already a skill with this name.");
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  writeFiles(dir, files);
  // A skill with this name may have been deleted earlier. Its history goes on.
  record(user, name, dir, note);
  return name;
}
export function newSkill(user: User, title: string, description: string, body: string) {
  const name = slug(title);
  if (!name) throw wrong("Give it a name with letters or numbers.");
  return place(user, name, { "SKILL.md": [Buffer.from(joinSkill("", { name, description, body })).toString("base64"), 0] }, "Made again");
}
export function copySkill(user: User, from: string) {
  const files = readFiles(need(user, from).dir), base = slug(`my-${from}`), taken = new Set(onDisk(user).map((skill) => skill.name));
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}-${i}`;
  files["SKILL.md"] = [Buffer.from(joinSkill(textOf(files), { name })).toString("base64"), 0];
  return place(user, name, files, "Made again");
}
/** Deletes an own skill, also for everyone it was shared with. Gives back who lost it. */
export function deleteSkill(user: User, name: string) {
  const { dir } = needOwn(user, name), shared = sharedRow(name), lost = shared?.owner_id === user.id ? receivers(shared) : [];
  record(user, name, dir, "Changed by your agent");
  if (shared?.owner_id === user.id) run("DELETE FROM shared_skills WHERE name = ?", name);
  remove(dir);
  return lost;
}
export function setSkill(user: User, name: string, on: boolean) {
  if (!find(user, name)) throw wrong("Skill not found.", 404);
  if (!on && name === "hermes-agent") throw wrong("Hermes needs this skill, so it stays on.");
  if (on) run("DELETE FROM skills_off WHERE user_id = ? AND name = ?", user.id, name); else run("INSERT OR IGNORE INTO skills_off (user_id, name) VALUES (?, ?)", user.id, name);
}

/** Someone's own skill with the same name is used instead of the shared one. */
const hides = (user: User, name: string) => scan(localRoot(user)).some((skill) => skill.name === name);
export function shareChoices(user: User, name: string) {
  const { dir } = needOwn(user, name), files = readFiles(dir), links = [...OWNER_LINKS, "ghl_token.py"], shared = sharedRow(name), people = new Set(all<{ user_id: string }>("SELECT user_id FROM skill_people WHERE name = ?", name).map((row) => row.user_id));
  return {
    everyone: Boolean(shared?.everyone), files: showFiles(files).length, ownerLinks: Object.keys(files).some((path) => { const text = textOf(files, path); return links.some((link) => text.includes(link)); }),
    people: all<User & { agent: number }>("SELECT users.*, id IN (SELECT user_id FROM bots) AS agent FROM users WHERE id <> ? ORDER BY name", user.id).map((person) => ({ id: person.id, name: person.name, agent: Boolean(person.agent), on: people.has(person.id), hidden: hides(person, name) })),
  };
}
/** Chooses who has a skill. The people who already had it keep their version until the next push. Gives back everyone for whom something changed. */
export function shareSkill(user: User, name: string, everyone: boolean, ids: string[]) {
  const { dir } = needOwn(user, name);
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw wrong("This skill's name has signs that do not work for sharing. Make a copy of it and share that.");
  const before = sharedRow(name), had = before ? receivers(before) : [], version = record(user, name, dir, "Changed by your agent");
  db.transaction(() => {
    run("DELETE FROM skill_people WHERE name = ?", name);
    if (!everyone && !ids.length) { run("DELETE FROM shared_skills WHERE name = ?", name); return; }
    run("INSERT INTO shared_skills (name, owner_id, everyone, version) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO UPDATE SET everyone = excluded.everyone", name, user.id, Number(everyone), version);
    for (const id of ids) run("INSERT INTO skill_people (name, user_id) SELECT ?, id FROM users WHERE id = ? AND id <> ?", name, id, user.id);
  })();
  const now = sharedRow(name), has = now ? receivers(now) : [];
  return [...had.filter((person) => !has.some((other) => other.id === person.id)), ...has.filter((person) => !had.some((other) => other.id === person.id))];
}
/** Gives everyone who has the skill the version the owner has now. */
export function pushSkill(user: User, name: string) {
  const { dir } = needOwn(user, name), shared = sharedRow(name);
  if (!shared) throw wrong("This skill is not shared with anyone.");
  run("UPDATE shared_skills SET version = ? WHERE name = ?", record(user, name, dir, "Changed by your agent"), name);
  return receivers(shared);
}
