import { randomBytes } from "node:crypto";
import { newId, one, run, type User } from "./db.ts";
import { config } from "./config.ts";
import { createProfile } from "./hermes.ts";
import { connectedProfiles } from "./live.ts";

const isServed = () => fetch(`${config.hermesUrl}/health`).then((response) => response.ok, () => false);

export const hashPassword = (value: string) => Bun.password.hash(value, "argon2id");

/** Adds a person and their own Hermes profile. If the profile cannot be made, the person is not added either. */
export async function createUser(input: { name: string; email: string; password: string; role: "owner" | "user" }) { return add(input); }
/** Adds a bot. It has a profile like a person, but nobody can log in as it. */
export async function createBot(name: string, job: string, face: string, label = "") {
  return add({ name, email: `bot-${newId()}@koup.invalid`, password: randomBytes(32).toString("hex"), role: "user" }, job, face, label);
}
async function add(input: { name: string; email: string; password: string; role: "owner" | "user" }, job?: string, face = "", label = "") {
  const id = newId(), word = input.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "").slice(0, 16) || "user";
  run("INSERT INTO users (id, email, name, role, password_hash, profile, mcp_token, created_at, face, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'blue')", id, input.email.trim().toLowerCase(), input.name.trim(), input.role,
    await hashPassword(input.password), `koup-${word}-${id.slice(0, 6)}`, randomBytes(32).toString("base64url"), Date.now(), face);
  if (job !== undefined) run("INSERT INTO bots (user_id, job, label) VALUES (?, ?, ?)", id, job, label);
  const user = one<User>("SELECT * FROM users WHERE id = ?", id)!;
  try { await createProfile(user); } catch (error) { run("DELETE FROM users WHERE id = ?", id); throw error; }
  // A chat that starts before Hermes has connected would not have the company apps.
  for (let i = 0; i < 150 && !connectedProfiles.has(id) && await isServed(); i++) await Bun.sleep(1000);
  return user;
}
