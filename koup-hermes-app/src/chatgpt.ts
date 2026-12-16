import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "./config.ts";

type Entry = { id?: string; access_token?: string; refresh_token?: string; priority?: number };
const ends = (token: string) => { try { return (JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")).exp as number) * 1000; } catch { return 0; } };
/** A sign-in that was copied from elsewhere has the words "not-shared…" where the key for renewing would be. */
// Every ChatGPT sign-in that Hermes keeps for all profiles together. The newest comes first.
function signIns() {
  const file = join(config.root, "data/auth.json");
  if (!existsSync(file)) return [];
  const saved = JSON.parse(readFileSync(file, "utf8")), pool: Entry[] = saved.credential_pool?.["openai-codex"] ?? [], first: Entry | undefined = saved.providers?.["openai-codex"]?.tokens;
  return [...pool, ...(first ? [first] : [])].flatMap((item) => item.access_token ? [{ id: item.id, token: item.access_token, ends: ends(item.access_token), renews: Boolean(item.refresh_token && !item.refresh_token.startsWith("not-shared")) }] : []).sort((a, b) => b.ends - a.ends);
}
/** The token Koup asks ChatGPT for the limits and the models with. It never leaves the server. */
export function chatGptToken() { try { return signIns()[0]?.token ?? null; } catch { return null; } }
export function chatGptState() { let found; try { found = signIns()[0]; } catch { /* being written just now */ } return { connected: Boolean(found && (found.renews || found.ends > Date.now())), renews: Boolean(found?.renews), ends: found?.ends || null, signIn: current && { code: current.code, url: current.url, state: current.state, error: current.error } }; }

type SignIn = { code: string | null; url: string | null; state: "starting" | "waiting" | "done" | "failed"; error: string | null; stop: () => void };
let current: SignIn | null = null;
const COLOURS = /\x1b\[[0-9;]*m/g;
export function cancelSignIn() { if (current && ["starting", "waiting"].includes(current.state)) current.stop(); current = null; }
/** Starts Hermes's own sign-in and waits until it shows the code. Hermes then waits 15 minutes and saves the sign-in by itself. */
export async function startSignIn(done: () => void) {
  if (current?.state === "waiting") return;
  cancelSignIn();
  const before = signIns().flatMap((item) => item.id ?? []);
  const child = Bun.spawn([config.hermesCommand, "auth", "add", "openai-codex", "--type", "oauth", "--no-browser"], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const mine: SignIn = current = { code: null, url: null, state: "starting", error: null, stop: () => child.kill() };
  let said = "";
  const hear = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const part of stream as unknown as AsyncIterable<Uint8Array>) {
      said = (said + decoder.decode(part, { stream: true }).replace(COLOURS, "")).slice(-8000);
      const url = said.match(/https:\/\/auth\.openai\.com\/\S+/)?.[0], code = said.match(/Enter this code:\s+([A-Z0-9-]{6,16})\s/)?.[1];
      if (mine.state === "starting" && url && code) Object.assign(mine, { url, code, state: "waiting" });
    }
  };
  const reading = Promise.all([hear(child.stdout), hear(child.stderr)]);
  void child.exited.then(async (status) => {
    await reading;
    if (current !== mine) return;
    if (status) { mine.state = "failed"; mine.error = said.match(/Login failed: (.+)/)?.[1]?.slice(0, 200) ?? "Hermes could not finish the sign-in."; console.error(`ChatGPT sign-in failed: ${mine.error}`); return; }
    mine.state = "done";
    // Signing in again ends the earlier sign-in of the same account, so agents must not go on trying it.
    for (const id of before) await Bun.spawn([config.hermesCommand, "auth", "remove", "openai-codex", id], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited;
    done();
  });
  for (let i = 0; i < 300 && mine.state === "starting"; i++) await Bun.sleep(100);
  if (mine.state === "starting") { cancelSignIn(); throw new Error("Hermes did not give a code."); }
}
