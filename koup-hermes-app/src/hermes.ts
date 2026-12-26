import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stringify } from "yaml";
import { ARTIFACT_SKILL } from "./artifacts.ts";
import { soulText, styleOf } from "./behave.ts";
import { botSoul, getBot } from "./bots.ts";
import { config, TOOLS } from "./config.ts";
import { all, type User } from "./db.ts";
import { powerOf } from "./power.ts";
import { sharedRoot, skillsOff, syncShared } from "./skills.ts";

export const profileDir = (user: Pick<User, "profile">) => join(config.profilesDir, user.profile);
export const filesDir = (user: Pick<User, "profile">) => join(profileDir(user), "files");

const HINT = [
  "You are chatting in the Koup web app, which shows GitHub-flavoured Markdown. Use real Markdown tables for tables.",
  "Files in /workspace are kept. To give the user a file, save it in /workspace and write its full path.",
  "To show a chart, report, dashboard, page, prototype, diagram or picture, use the koup tool artifact instead of giving a file. Change an earlier one with its edit action.",
  "Only for photos, art and other generated images use image_generate. The result is also in /workspace/images under the same file name. Write that full path so the user sees the picture.",
  "A schedule made in this chat posts its results back into this chat.",
  "The koup tool messages reaches other bots and people. Answers come back into this chat by themselves.",
  "Company apps such as Meta Ads and any app the user added are reached with the koup tools: apps, use_app and add_app.",
  "Act first, then report: when people ask for something or say \"try again\", do it with your tools instead of asking back. Ask only when you cannot find out what they mean. Koup shows a card by itself when a change needs a yes, so never ask for that yes in words. If the exact form is not possible or not sure, do the closest thing that serves the same purpose and starts, sends and spends nothing, and say what it became: asked for a draft where only a paused ad is possible, make the paused ad. Your skills, job, apps and rights can change while a chat goes on, and what you have now counts, not what you said earlier in the chat: that you cannot do something, or a limit you proposed yourself and the person only said yes to, is no reason to stop. Limits people set, in your instructions or in their own words, still count.",
].join(" ");

const BOT_HINT = HINT.replace("A schedule made in this chat posts its results back into this chat.", "Koup gives each schedule its own chat and posts the results there.");

/** The owner's agent gets these directly. The values are in the owner's Hermes .env file. */
export const OWNER_LINKS = ["KOUP_LIVE_READONLY_DATABASE_URL", "GHL_API_BASE_URL", "GHL_CREDENTIALS_ENCRYPTION_KEY", "WINDSOR_API_KEY", "WINDSOR_DATA_BASE_URL", "WINDSOR_ONBOARD_BASE_URL"];
const OWNER_HINT = [
  "",
  "In the terminal you have direct links as environment variables. Live Koup database (read-only PostgreSQL): psql \"$KOUP_LIVE_READONLY_DATABASE_URL\".",
  "GHL: run python3 /workspace/ghl_token.py to list clients, and python3 /workspace/ghl_token.py '<client name>' to get that client's location_id and current access token from the database; call $GHL_API_BASE_URL with it as a Bearer token and the header Version: 2021-07-28. Koup Platform renews these tokens; never renew one yourself, because that would break its sync.",
  "Windsor: $WINDSOR_DATA_BASE_URL with api_key=$WINDSOR_API_KEY.",
].join(" ");

/** On the server nobody has these links: Windsor and GHL are company apps there (`src/windsor-ghl.ts`). */
const hasLinks = (user: User) => { try { return /^WINDSOR_API_KEY=./m.test(readFileSync(join(profileDir(user), ".env"), "utf8")); } catch { return false; } };
function writePrivate(path: string, body: string) {
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temp, body, { mode: 0o600 });
  renameSync(temp, path);
}

/** Writes the person's Hermes settings. Hermes reads them again at the next message. */
export function writeProfileConfig(user: User) {
  const off = new Set(all<{ tool: string }>("SELECT tool FROM tools_off WHERE user_id = ?", user.id).map((row) => row.tool));
  const bot = getBot(user.id);
  // A bot cannot search its past chats, because several people talk to it and each of them has private chats.
  const sets = ["todo", "koup", ...TOOLS.filter((tool) => !off.has(tool.id)).flatMap((tool) => [...tool.sets])].filter((name) => !bot || name !== "session_search");
  mkdirSync(filesDir(user), { recursive: true, mode: 0o700 });
  const skill = join(profileDir(user), "skills/koup/koup-artifacts");
  mkdirSync(skill, { recursive: true, mode: 0o700 });
  writePrivate(join(skill, "SKILL.md"), ARTIFACT_SKILL);
  syncShared(user);
  // Someone who never changed how their agent talks keeps the file Hermes made.
  if (bot || user.style) writePrivate(join(profileDir(user), "SOUL.md"), bot ? botSoul(bot) : soulText(styleOf(user)));
  writePrivate(join(profileDir(user), "config.yaml"), stringify({
    _config_version: 59,
    model: { default: "gpt-6.2-sol", provider: "openai-codex", base_url: "https://chatgpt.com/backend-api/codex" },
    timezone: config.timezone,
    // Helpers finish inside the same answer, so the person sees one complete result.
    delegation: { max_concurrent_children: 3, gateway_mode: "inline" },
    // One schedule at a time for each person and each bot. The others wait. This is separate from the places for chats.
    cron: { max_parallel_jobs: 1 },
    // Commands run inside the person's own container, so Hermes does not stop to ask about each one.
    approvals: { mode: "off", unattended_mode: "approve", cron_mode: "approve" },
    platform_hints: { api_server: { replace: user.role === "owner" && hasLinks(user) ? HINT + OWNER_HINT : bot ? BOT_HINT : HINT } },
    platform_toolsets: { api_server: sets, cron: sets.filter((name) => name !== "cronjob") },
    terminal: {
      backend: "docker", docker_image: config.sandboxImage, docker_run_as_host_user: true, container_persistent: true,
      docker_volumes: [`${filesDir(user)}:/workspace`], container_cpu: powerOf(user).cpu, container_memory: Math.round(powerOf(user).ram * 1024),
      // Docker copies the address book of the Wi-Fi at the moment the container is made. After a change of Wi-Fi nothing could be found any more, so it gets fixed ones.
      // When the server is busy, everything else on it goes first. 1024 is the normal weight.
      docker_extra_args: ["--cpu-shares", "256", "--dns", "1.1.1.1", "--dns", "8.8.8.8", ...(config.terminalNetwork ? ["--network", config.terminalNetwork] : [])], ...(user.role === "owner" && hasLinks(user) ? { docker_forward_env: OWNER_LINKS } : {}), cwd: "/workspace", timeout: 180,
    },
    skills: { external_dirs: [sharedRoot(user)], disabled: skillsOff(user) },
    plugins: { enabled: [], disabled: [] },
    // Pictures are made with the same ChatGPT login. Without this Hermes does not offer the tool at all.
    image_gen: { provider: "openai-codex" },
    auxiliary: { title_generation: { enabled: false } },
    mcp_servers: {
      koup: { url: config.mcpUrl, headers: { Authorization: `Bearer ${user.mcp_token}` }, timeout: 180 },
    },
  }));
}

/** Chats that are already open keep their old instructions. This asks Hermes to read them again at each chat's next message. */
const refreshing = new Map<string, Timer>();
export function refreshChats(user: User) {
  clearTimeout(refreshing.get(user.id));
  // Several changes in a row are told once.
  refreshing.set(user.id, setTimeout(async () => {
    refreshing.delete(user.id);
    const error = await refreshNow(user);
    if (error) console.error(`refresh of ${user.profile}: ${error}`);
  }, 1000));
}
async function refreshNow(user: User) {
  const child = Bun.spawn([config.hermesCommand, "-p", user.profile, "sessions", "refresh-prompts"], { stdout: "ignore", stderr: "pipe" });
  const [code, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  return code ? error.slice(-300) || `code ${code}` : null;
}
/** At the start: writes everyone's settings. A chat with a bot never ends, so after an update that changes what bots are told, open chats must hear it too. One after the other, to keep the server quiet. */
export async function renewSettings(people: User[]) {
  const read = (user: User) => { try { return readFileSync(join(profileDir(user), "config.yaml"), "utf8"); } catch { return null; } };
  const changed = people.filter((user) => { const before = read(user); writeProfileConfig(user); return before !== null && before !== read(user); });
  for (const user of changed) for (let tries = 1; ; tries++) {
    const error = await refreshNow(user).catch((problem) => (problem as Error).message);
    if (!error) break;
    // Hermes may be starting again just now.
    if (tries === 3) { console.error(`refresh of ${user.profile}: ${error}`); break; }
    await Bun.sleep(20_000);
  }
}

export async function createProfile(user: User) {
  if (!existsSync(profileDir(user))) {
    const child = Bun.spawn([config.hermesCommand, "profile", "create", user.profile, "--no-alias"], { stdout: "pipe", stderr: "pipe" });
    const finished = Promise.all([child.exited, new Response(child.stderr).text()]);
    let running = true;
    void finished.then(() => { running = false; });
    // Hermes starts using a profile as soon as its folder exists, so the settings must be there early.
    while (running && !existsSync(profileDir(user))) await Bun.sleep(50);
    if (existsSync(profileDir(user))) writeSettings(user);
    const [code, error] = await finished;
    if (code !== 0 || !existsSync(profileDir(user))) throw new Error(`Hermes could not create the profile: ${error.slice(-300)}`);
  }
  writeSettings(user);
}
/** Deletes a profile with everything in it, and the container its terminal worked in. */
export async function deleteProfile(user: User) {
  if (!/^koup-[a-z0-9]+-[0-9a-f]{6}$/.test(user.profile)) throw new Error("This is not a profile that Koup made.");
  clearTimeout(refreshing.get(user.id)); refreshing.delete(user.id);
  const call = async (...command: string[]) => {
    const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [code, out, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    return { code, out, said: (error || out).slice(-400) };
  };
  const boxes = await call("docker", "ps", "-aq", "--filter", `label=hermes-profile=${user.profile}`, "--filter", "label=koup-agents.image=sandbox");
  if (boxes.code) throw new Error(`containers of ${user.profile}: ${boxes.said}`);
  const ids = boxes.out.split("\n").filter(Boolean);
  if (ids.length) { const gone = await call("docker", "rm", "-f", ...ids); if (gone.code) throw new Error(`containers of ${user.profile}: ${gone.said}`); }
  if (!existsSync(profileDir(user))) return;
  const { code, said } = await call(config.hermesCommand, "profile", "delete", user.profile, "-y");
  if (code) console.warn(`delete of ${user.profile}: ${said}`);
  if (existsSync(profileDir(user))) throw new HermesError("Hermes could not delete everything yet. This person is turned off now. Try to delete them again in a minute.", 503);
}
function writeSettings(user: User) {
  const env = join(profileDir(user), ".env");
  writePrivate(env, `API_SERVER_KEY=${createHmac("sha256", user.mcp_token).update("hermes-api").digest("hex")}\n`);
  writeProfileConfig(user);
}

function apiKey(user: Pick<User, "profile">) {
  const match = readFileSync(join(profileDir(user), ".env"), "utf8").match(/^API_SERVER_KEY=(.+)$/m);
  if (!match) throw new Error("This Hermes profile has no key.");
  return match[1].trim();
}

export class HermesError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

export async function hermesRaw(user: User, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${apiKey(user)}`);
  if (init.body) headers.set("Content-Type", "application/json");
  let response: Response;
  try { response = await fetch(`${config.hermesUrl}/p/${user.profile}${path}`, { ...init, headers }); }
  catch { throw new HermesError("Hermes is not answering right now. It may be starting again.", 503); }
  if (!response.ok) {
    const body = await response.text();
    let message = body.slice(0, 300);
    try { const parsed = JSON.parse(body); message = parsed.error?.message ?? parsed.error ?? message; } catch { /* keep the text */ }
    throw new HermesError(String(message), response.status);
  }
  return response;
}
export async function hermes<T>(user: User, path: string, init?: RequestInit): Promise<T> {
  return (await hermesRaw(user, path, { signal: AbortSignal.timeout(20_000), ...init })).json() as Promise<T>;
}

/** Reads a server-sent event stream as JSON objects. */
export async function* readEvents(response: Response): AsyncGenerator<Record<string, any>> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let end: number;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("\n");
      buffer = buffer.slice(end + 2);
      if (data) yield JSON.parse(data);
    }
  }
}

const DELIMITER = "\n§\n";
const MEMORY_FILES = { memory: "MEMORY.md", user: "USER.md" } as const;
export type MemoryKind = keyof typeof MEMORY_FILES;
const memoryPath = (user: User, kind: MemoryKind) => join(profileDir(user), "memories", MEMORY_FILES[kind]);
function readMemory(user: User, kind: MemoryKind) {
  const path = memoryPath(user, kind);
  return existsSync(path) ? readFileSync(path, "utf8").split(DELIMITER).map((entry) => entry.trim()).filter(Boolean) : [];
}
export const listMemory = (user: User) =>
  (Object.keys(MEMORY_FILES) as MemoryKind[]).flatMap((kind) => readMemory(user, kind).map((text) => ({ kind, text })));
/** How many letters Hermes keeps in each file. What is over the limit is refused, as Hermes does itself. */
export const MEMORY_LIMITS = { memory: 2200, user: 1375 } as const;
/** Adds an entry, or changes `old` into `text`. Gives a problem in plain words when it does not work. */
export function saveMemory(user: User, kind: MemoryKind, text: string, old?: string) {
  const entries = readMemory(user, kind), index = old === undefined ? entries.length : entries.indexOf(old);
  if (index < 0) return "This entry was changed in the meantime. Open the page again.";
  if (entries.some((entry, i) => entry === text && i !== index)) return "This is already saved.";
  entries[index] = text;
  if (entries.join(DELIMITER).length > MEMORY_LIMITS[kind]) return "There is not enough space. Shorten it or delete something first.";
  mkdirSync(join(profileDir(user), "memories"), { recursive: true, mode: 0o700 });
  writePrivate(memoryPath(user, kind), entries.join(DELIMITER));
  return null;
}
export function deleteMemory(user: User, kind: MemoryKind, text: string) {
  const entries = readMemory(user, kind);
  const index = entries.indexOf(text);
  if (index < 0) return false;
  entries.splice(index, 1);
  writePrivate(memoryPath(user, kind), entries.join(DELIMITER));
  return true;
}
