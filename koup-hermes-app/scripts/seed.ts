// First setup: the owner, two test people and the practice Meta app. Safe to run again; it only adds what is missing.
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../src/config.ts";
import { newId, one, run, seal, type Mcp, type User } from "../src/db.ts";
import { createUser } from "../src/people.ts";
import { PRACTICE_URL } from "../src/practice-meta.ts";

const ownerEmail = process.argv[2];
if (!ownerEmail) throw new Error("Usage: bun scripts/seed.ts <owner email>");
const people = [["Sachita", ownerEmail, "owner"], ["Maya", "maya@koup.test", "user"], ["Ben", "ben@koup.test", "user"]] as const;
const lines: string[] = [];
for (const [name, email, role] of people) {
  if (one("SELECT 1 AS found FROM users WHERE email = ?", email.toLowerCase())) continue;
  const password = randomBytes(9).toString("base64url");
  await createUser({ name, email, role, password });
  lines.push(`${name} (${role})\n  email: ${email}\n  password: ${password}\n`);
  console.log(`Added ${name}`);
}
if (!one("SELECT 1 AS found FROM mcps WHERE url = ?", PRACTICE_URL))
  run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, 'Meta Ads (practice)', ?, 1, ?, 'connected', ?)", newId(), PRACTICE_URL, seal({}), Date.now());
const meta = one<Mcp>("SELECT * FROM mcps WHERE url = ?", PRACTICE_URL)!;
for (const [name, email, role] of people) {
  const user = one<User>("SELECT * FROM users WHERE email = ?", email.toLowerCase())!;
  run("INSERT OR IGNORE INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, ?)", meta.id, user.id, Number(role === "owner" || name === "Maya"));
}
if (lines.length) { const path = join(config.dataDir, `first-logins-${Date.now()}.txt`); writeFileSync(path, lines.join("\n"), { mode: 0o600 }); console.log(`Logins are in ${path}`); }
