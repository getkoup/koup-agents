import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import { all, one, type User } from "./db.ts";
import { hermes } from "./hermes.ts";

export const DEFAULT_MODEL = "gpt-6.2-sol";
const LONG = "-900k", FILE = join(config.dataDir, "models.json");

/** "gpt-6.2-sol-900k" is the long-chat version of "gpt-6.2-sol". */
export function showModel(id: string) {
  const long = id.endsWith(LONG), [brand = "", number = "", ...rest] = id.slice(0, long ? -LONG.length : undefined).split("-");
  return { id, long, label: brand === "gpt" && number ? [`GPT-${number}`, ...rest.map((word) => word[0]?.toUpperCase() + word.slice(1))].join(" ") : id };
}

let ids: string[] = [DEFAULT_MODEL, "gpt-6-luna"];
try { const kept = JSON.parse(readFileSync(FILE, "utf8")); if (Array.isArray(kept) && kept.includes(DEFAULT_MODEL)) ids = kept; } catch { /* not asked yet */ }
/** When the ChatGPT login ends, read from the date inside the login itself. The login never leaves this function. */
export function loginEnds() {
  try {
    const { providers } = JSON.parse(readFileSync(join(config.root, "data/auth.json"), "utf8")), token: string = providers["openai-codex"].tokens.access_token;
    return Number(JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")).exp) * 1000 || null;
  } catch { return null; }
}
export const models = () => ids.map(showModel);
export const hasModel = (id: string) => ids.includes(id);

/** Asks ChatGPT, through Hermes, which models the shared login has. */
async function refresh() {
  const user = one<User>("SELECT * FROM users WHERE role = 'owner' AND active = 1 ORDER BY created_at");
  if (!user) return false;
  const found = await hermes<{ providers?: { slug: string; models?: string[] }[] }>(user, "/api/model/options?refresh=1&include_unconfigured=0");
  const list = found.providers?.find((item) => item.slug === "openai-codex")?.models;
  // When ChatGPT does not answer, Hermes gives a short built-in list without the newest models. Then the last real list stays.
  if (!list?.includes(DEFAULT_MODEL)) return false;
  ids = list;
  writeFileSync(FILE, JSON.stringify(ids));
  return true;
}
export async function keepModelsFresh() {
  const worked = await refresh().catch((error) => { console.error(`model list: ${(error as Error).message}`); return false; });
  setTimeout(keepModelsFresh, worked ? 3_600_000 : 300_000);
}

export type Skill = { name: string; description: string };
export async function listSkills(user: User): Promise<Skill[]> {
  const found = await hermes<any>(user, "/v1/skills");
  return (Array.isArray(found) ? found : found.data ?? found.skills ?? []).map((skill: Skill) => ({ name: skill.name, description: skill.description }));
}
/** The skills a person can start with "/". None when the owner turned skills off for them. */
export const skillCommands = async (user: User) => one("SELECT 1 AS found FROM tools_off WHERE user_id = ? AND tool = 'skills'", user.id) ? [] : listSkills(user);

/** What the agent is told when a message starts with "/skill-name". Other text that starts with "/" is a normal message. */
export function skillNote(text: string, skills: Skill[]) {
  const name = text.match(/^\/(\S+)/)?.[1], skill = name && skills.find((item) => item.name.toLowerCase() === name.toLowerCase());
  return skill ? `The person chose your skill "${skill.name}" for this message by starting it with /${name}. Open it with skill_view before you do anything else, then follow it. If it needs something the person did not say, ask for that.` : null;
}
