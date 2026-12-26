import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";
import { all, type Mcp } from "./db.ts";
import type { AppTool } from "./outbound.ts";

/** The app connections that Hermes brings along. Hermes's makers (Nous) keep the sign-in at each app, Koup keeps who may use it.
 *  Each person, each bot and the company has an account of its own there, in a folder the agents cannot open. */
const LINK = "koup://hermes/", homes = join(config.dataDir, "connections");
export const isHermesApp = (mcp: Pick<Mcp, "url">) => mcp.url.startsWith(LINK);
const slugOf = (url: string) => url.slice(LINK.length);
const homeOf = (ownerId: string | null) => join(homes, ownerId ?? "company");
export class ConnectError extends Error { constructor(message: string, readonly code: string) { super(message); } }

const script = readFileSync(join(import.meta.dir, "hermes-apps.py"), "utf8");
let found: string[] | null = null;
/** Runs a program in the Python of Hermes: with a command of the server, or straight from the Hermes on this computer. */
function python(code: string) {
  if (config.connectCommand) return { command: [config.connectCommand, "koup-python", code], env: process.env };
  const env: Record<string, string | undefined> = { ...process.env, HOME: join(config.connectRoot, "home"), HERMES_HOME: join(config.connectRoot, "data") }, app = join(config.connectRoot, "app");
  delete env.DBUS_SESSION_BUS_ADDRESS;
  if (!found || !existsSync(found[0]!)) found = JSON.parse(Bun.spawnSync([join(app, ".hermes/bin/hermes"), "--print-runtime-command"], { env, stdin: "ignore", timeout: 20_000 }).stdout.toString()) as string[];
  return { command: [found[0]!, "-I", "-c", `import sys; sys.path.insert(0, ${JSON.stringify(app)})\n${code}`], env };
}
async function ask<T>(ownerId: string | null, body: object): Promise<T> {
  mkdirSync(homes, { recursive: true, mode: 0o700 });
  const { command, env } = python(script);
  const child = Bun.spawn(command, { env, stdin: new Blob([JSON.stringify({ ...body, home: homeOf(ownerId) })]), stdout: "pipe", stderr: "pipe", timeout: 170_000 });
  const [out, said] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  let answer: { ok?: T; error?: { code: string; message: string } };
  try { answer = JSON.parse(out); } catch { console.error(`app connections: ${said.slice(-400)}`); throw new ConnectError("Hermes did not answer.", "NO_ANSWER"); }
  if (answer.error) throw new ConnectError(answer.error.message, answer.error.code);
  return answer.ok as T;
}
/** The first question of an owner makes their account, so two at once must not both make one. */
const queues = new Map<string | null, Promise<unknown>>();
function inOrder<T>(ownerId: string | null, work: () => Promise<T>) {
  const next = (queues.get(ownerId) ?? Promise.resolve()).then(work, work);
  queues.set(ownerId, next.catch(() => {}));
  return next;
}

type Listed = { slug: string; name: string; description: string; category: string; logoUrl?: string };
let list: { at: number; apps: Listed[] } | null = null, loading: Promise<Listed[]> | null = null;
/** All apps Hermes can connect. An older list is better than none. */
export async function hermesApps(): Promise<Listed[]> {
  if (list && Date.now() - list.at < 6 * 3_600_000) return list.apps;
  loading ??= ask<Listed[]>(null, { do: "catalog" }).then((apps) => { list = { at: Date.now(), apps }; return apps; }).finally(() => { loading = null; });
  return list ? loading.catch(() => list!.apps) : loading;
}
/** Apps in that list which Koup connects straight at the app. On 26 December 2026 the way through Hermes's makers failed for Higgsfield. */
const DIRECT: Record<string, string> = { higgsfield_mcp: "https://mcp.higgsfield.ai/mcp" };
export const isDirect = (url: string) => Object.values(DIRECT).includes(url);
export const linkOf = (app: Pick<Listed, "slug">) => DIRECT[app.slug] ?? LINK + app.slug;
export const hermesApp = async (url: string) => (await hermesApps()).find((app) => linkOf(app) === url);

const logos = new Map<string, Promise<{ type: string; body: ArrayBuffer } | null>>();
/** The logo of an app, passed on by Koup so that browsers do not ask another company for it. */
export async function logo(slug: string) {
  const from = (await hermesApps()).find((app) => app.slug === slug)?.logoUrl;
  if (!from?.startsWith("https://")) return null;
  if (!logos.has(slug)) logos.set(slug, (async () => {
    const answer = await fetch(from, { signal: AbortSignal.timeout(10_000) }), type = answer.headers.get("content-type") ?? "", body = await answer.arrayBuffer();
    return answer.ok && type.startsWith("image/") && body.byteLength < 500_000 ? { type, body } : null;
  })().catch(() => { logos.delete(slug); return null; }));
  return logos.get(slug)!;
}

type Started = { status: string; connect_url: string | null; connection_id: string | null; status_reason: string | null; instruction: string | null };
/** Starts a sign-in. The page of the app opens with the link. */
export const start = (mcp: Mcp, id?: string) => inOrder(mcp.owner_id, () => ask<Started>(mcp.owner_id, { do: "start", app: slugOf(mcp.url), id }));
export const state = async (mcp: Mcp, id: string) => (await ask<{ status: string }>(mcp.owner_id, { do: "status", id })).status;
export async function signOut(mcp: Mcp, id: string) {
  try { await ask(mcp.owner_id, { do: "remove", id }); } catch (error) { if (!(error instanceof ConnectError && error.code === "connection_not_found")) throw error; }
}
/** Removes the account of someone who is gone. */
export const forgetHome = (ownerId: string) => rmSync(homeOf(ownerId), { recursive: true, force: true });

const known = new Map<string, { at: number; tools: AppTool[] }>();
/** The tools of an app are the same for everyone. */
export async function hermesTools(mcp: Mcp) {
  const cached = known.get(mcp.url);
  if (cached && Date.now() - cached.at < 3_600_000) return cached.tools;
  const tools = await ask<AppTool[]>(mcp.owner_id, { do: "tools", app: slugOf(mcp.url) });
  known.set(mcp.url, { at: Date.now(), tools });
  return tools;
}
export const hermesCall = (mcp: Mcp, tool: string, args: Record<string, unknown>) => ask<{ data: unknown; error: { code?: string; message?: string } | null }>(mcp.owner_id, { do: "call", app: slugOf(mcp.url), tool, args });
export const allHermesApps = () => all<Mcp>("SELECT * FROM mcps WHERE url LIKE ?", `${LINK}%`);
