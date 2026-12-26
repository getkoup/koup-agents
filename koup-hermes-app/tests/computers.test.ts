import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startKoup } from "./fake-hermes.ts";
// @ts-ignore: the helper is plain JavaScript, so it runs on any computer
import { claudeItems, codexItems, hide } from "../helper/koup-helper.mjs";

// Claude Code and Codex on someone's own computer, with the real helper on made-up session files.
let koup: Awaited<ReturnType<typeof startKoup>>;
const cookies: Record<string, string> = {}, homes: string[] = [], helpers: Bun.Subprocess[] = [], HELPER = join(import.meta.dir, "../helper/koup-helper.mjs");
const raw = (who: string, path: string, method = "GET", body?: unknown) => fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who]! }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (who: string, path: string, method = "GET", body?: unknown) => { const response = await raw(who, path, method, body); if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`); return await response.json() as any; };
const until = async <T>(look: () => T | Promise<T>, right: (value: T) => unknown, seconds = 20) => { let value: T; for (let i = 0; i < seconds * 10; i++) { value = await look(); if (right(value)) return value; await Bun.sleep(100); } throw new Error(`Waited too long: ${JSON.stringify(value!)}`); };

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const lines = (rows: unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
const said = (text: string, at = ago(0), cwd = "/work/shop") => ({ type: "user", timestamp: at, cwd, message: { role: "user", content: text } });
const answered = (text: string, at = ago(0)) => ({ type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text }] } });
const claudeFile = (home: string, ref: string) => join(home, ".claude/projects/-work-shop", `${ref}.jsonl`);
const CODEX = "01a29fe9-ba63-7c80-8e24-3f0db2f30c21", codexFile = (home: string) => join(home, `.codex/sessions/2026/12/24/rollout-2026-12-24T10-00-00-${CODEX}.jsonl`);
const event = (payload: unknown, at = ago(0)) => ({ type: "event_msg", timestamp: at, payload });
function makeHome() {
  const home = mkdtempSync(join(tmpdir(), "koup-home-")); homes.push(home);
  for (const dir of [".claude/projects/-work-shop", ".claude/sessions", ".codex/sessions/2026/12/24"]) mkdirSync(join(home, dir), { recursive: true });
  writeFileSync(claudeFile(home, "old-one"), lines([said("Make the headlines shorter", ago(3000)), answered("Done. All three are shorter.", ago(2999)), { type: "custom-title", customTitle: "Landing page texts" }]));
  writeFileSync(claudeFile(home, "now-one"), lines([said("Fix the login page", ago(1))]));
  writeFileSync(claudeFile(home, "empty-one"), lines([{ type: "mode", mode: "normal" }]));
  writeFileSync(join(home, ".claude/sessions/1.json"), JSON.stringify({ pid: process.pid, sessionId: "now-one", status: "busy" }));
  writeFileSync(codexFile(home), lines([{ type: "session_meta", timestamp: ago(5000), payload: { id: CODEX, cwd: "/work/reports", thread_source: "user" } }, event({ type: "item_completed", item: { type: "UserMessage", id: "u", content: [{ type: "text", text: "Write the weekly report" }] } }, ago(5000)), event({ type: "task_complete" }, ago(4999))]));
  return home;
}
const env = (home: string) => ({ ...process.env, KOUP_HELPER_HOME: home, KOUP_HELPER_NO_SERVICE: "1", CLAUDE_CONFIG_DIR: "", CODEX_HOME: "" });
const helper = (home: string, ...args: string[]) => { const done = Bun.spawnSync(["node", HELPER, ...args], { env: env(home) }); return { ok: done.exitCode === 0, text: done.stdout.toString() + done.stderr.toString() }; };
const start = (home: string) => { const child = Bun.spawn(["node", HELPER, "run"], { env: env(home), stdout: "ignore", stderr: "inherit" }); helpers.push(child); return child; };
const connect = async (who: string, home: string, kind = "claude", old = false) => helper(home, "connect", koup.url, (await call(who, "/computers", "POST", { kind, old })).code);
const sessions = (who: string, more = "") => call(who, `/sessions${more}`);
const find = async (who: string, title: string) => { const all = await until(() => sessions(who), (data) => [...data.running, ...data.past].some((one: any) => one.title === title)); return [...all.running, ...all.past].find((one: any) => one.title === title); };
const words = (data: any) => data.items.map((item: any) => `${item.k}: ${item.text}`);

beforeAll(async () => {
  koup = await startKoup(5280);
  for (const who of ["olga", "maya", "ben"]) cookies[who] = (await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0]!;
}, 60_000);
afterAll(() => { for (const one of helpers) one.kill(); koup?.stop(); for (const home of homes) rmSync(home, { recursive: true, force: true }); });

test("keys and passwords are hidden, normal words stay", () => {
  const made = (start: string, many = 40) => start + "a1B2".repeat(many / 4);
  for (const secret of [made("sk-ant-api03-"), made("ghp_"), made("EAA", 80), `eyJ${"abcd".repeat(5)}.${"abcd".repeat(5)}.${"abcd".repeat(5)}`, "AKIAABCDEFGHIJKLMNOP"]) expect(hide(`the key is ${secret} ok`)).toBe("the key is [hidden] ok");
  for (const text of ["DB_PASSWORD=hunter2hunter", `{"password": "hunter2hunter"}`, `{\\"api_key\\":\\"hunter2hunter\\"}`, "postgres://bob:hunter2hunter@db/x", "Authorization: Bearer hunter2hunter", `d["refresh_token"]="hunter2hunter"`, "https://x.y/?token=hunter2hunter&a=1", "mysql --password hunter2hunter", "GHL_KEY='hunter2hunter'"]) expect(hide(text)).not.toContain("hunter2");
  for (const text of ["I changed the login page and ran 12 tests.", "The token count is high.", "https://koup.test/a?b=1", "const total = price * count;"]) expect(hide(text)).toBe(text);
});

test("what is shown of a session, and what is not", () => {
  const reads = new Set(), items = [
    { type: "user", isMeta: true, message: { content: "hidden words" } }, { type: "user", message: { content: "<task-notification>x</task-notification>" } }, { type: "user", isCompactSummary: true, message: { content: "summary" } }, { type: "user", isSidechain: true, message: { content: "to a helper" } },
    { type: "assistant", message: { content: [{ type: "thinking", thinking: "private" }, { type: "tool_use", id: "r", name: "Read", input: { file_path: "/work/shop/.env" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "r", content: "WHATEVER=this file holds" }] } },
    { type: "assistant", message: { content: [{ type: "tool_use", id: "b", name: "Bash", input: { command: "npm test" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "b", is_error: true, content: [{ type: "text", text: "1 failed" }] }] } },
  ].flatMap((row) => claudeItems(row, "/work/shop", reads)) as any[];
  expect(items.map(({ k, text, more, bad }) => [k, text, more, bad])).toEqual([["did", "Read .env", undefined, undefined], ["did", "Ran npm test", "npm test", undefined], ["out", "1 failed", undefined, true]]);
  const codex = [event({ type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "# AGENTS.md instructions for x" }] } }), { type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "rules" }] } },
    event({ type: "item_completed", item: { type: "CommandExecution", id: "c", command: ["zsh", "-lc", "cat .env"], parsed_cmd: [{ type: "read", path: "/work/shop/.env" }], aggregated_output: "WHATEVER=x", exit_code: 0 } }),
    event({ type: "item_completed", item: { type: "AgentMessage", content: [{ type: "Text", text: "Hello" }] } })].flatMap((row) => codexItems(row, "/work/shop")) as any[];
  expect(codex.map(({ k, text }) => [k, text])).toEqual([["did", "Read .env"], ["says", "Hello"]]);
});

let home = "", id = "";
test("a code connects a computer once, and its sessions appear only for that person", async () => {
  home = makeHome();
  const { code } = await call("maya", "/computers", "POST", { kind: "claude", old: false }), first = helper(home, "connect", koup.url, code);
  expect(first).toMatchObject({ ok: true }); expect(first.text).toContain("Connected: Claude Code");
  expect(helper(makeHome(), "connect", koup.url, code)).toMatchObject({ ok: false });
  expect(statSync(join(home, ".koup/computer.json")).mode & 0o777).toBe(0o600);
  start(home);
  const list = await until(() => sessions("maya"), (data) => data.running.length && data.past.length);
  expect(list.running.map((one: any) => [one.title, one.folder, one.state, one.kind])).toEqual([["Fix the login page", "shop", "work", "claude"]]);
  // Codex was not connected, and an empty session is not shown.
  expect(list.past.map((one: any) => one.title)).toEqual(["Landing page texts"]);
  id = list.running[0].id;
  for (const who of ["olga", "ben"]) { expect(await sessions(who)).toMatchObject({ connected: false, running: [], past: [] }); expect((await raw(who, `/sessions/${id}`)).status).toBe(404); expect((await raw(who, `/sessions/${id}`, "DELETE")).status).toBe(404); }
  const [computer] = await call("maya", "/computers"); for (const [path, method, body] of [["", "PATCH", { save: false }], ["/saved", "DELETE"], ["/claude", "DELETE"]] as const) expect((await raw("ben", `/computers/${computer.id}${path}`, method, body)).status).toBe(404);
  expect((await fetch(`${koup.url}/api/sessions`)).status).toBe(401);
  expect((await fetch(`${koup.url}/api/computer/list`, { method: "POST", body: "{}" })).status).toBe(410);
}, 40_000);

test("a running session is followed live and nothing is doubled or lost", async () => {
  await until(() => call("maya", `/sessions/${id}`), (data) => data.items.length === 1);
  for (let i = 0; i < 40; i++) { appendFileSync(claudeFile(home, "now-one"), lines([answered(`Step ${i}`)])); if (i === 20) await koup.restart(); if (i % 8 === 0) await Bun.sleep(300); }
  // A line that is only half written is read when it is complete.
  const last = lines([answered("The end")]); appendFileSync(claudeFile(home, "now-one"), last.slice(0, 30)); await Bun.sleep(1500); appendFileSync(claudeFile(home, "now-one"), last.slice(30));
  const data = await until(() => call("maya", `/sessions/${id}`), (data) => words(data).at(-1) === "says: The end", 40);
  expect(words(data)).toEqual(["you: Fix the login page", ...Array.from({ length: 40 }, (_, i) => `says: Step ${i}`), "says: The end"]);
  expect((await call("maya", `/sessions/${id}?after=${data.items.at(-2).n}`)).items.length).toBe(1);
  expect((await call("maya", `/sessions/${id}?before=3`)).items.map((item: any) => item.n)).toEqual([1, 2]);
}, 90_000);

test("an old session comes when it is opened", async () => {
  const old = await find("maya", "Landing page texts"); expect(old.saved).toBe(false);
  await call("maya", `/sessions/${old.id}`);
  expect(words(await until(() => call("maya", `/sessions/${old.id}`), (data) => data.items.length))).toEqual(["you: Make the headlines shorter", "says: Done. All three are shorter."]);
  expect((await find("maya", "Landing page texts")).saved).toBe(true);
  expect((await sessions("maya", "?find=headl")).past.length + (await sessions("maya", "?find=LANDING")).past.length).toBe(1);
}, 30_000);

test("with saving off, a session can be read but nothing is kept", async () => {
  const [computer] = await call("maya", "/computers");
  await call("maya", `/computers/${computer.id}`, "PATCH", { save: false });
  await call("maya", `/computers/${computer.id}/saved`, "DELETE");
  await call("maya", `/sessions/${id}`);
  await until(() => call("maya", `/sessions/${id}`), (data) => data.items.length === 42);
  appendFileSync(claudeFile(home, "now-one"), lines([answered("Not saved")]));
  expect(words(await until(() => call("maya", `/sessions/${id}`), (data) => data.items.length === 43)).at(-1)).toBe("says: Not saved");
  expect((await call("maya", "/computers"))[0].saved).toBe(0);
  await call("maya", `/computers/${computer.id}`, "PATCH", { save: true });
  appendFileSync(claudeFile(home, "now-one"), lines([answered("Saved again")]));
  await until(() => call("maya", "/computers"), ([one]) => one.saved === 1);
  expect((await until(() => call("maya", `/sessions/${id}`), (data) => data.items.length === 44)).items.map((item: any) => item.n)).toEqual(Array.from({ length: 44 }, (_, i) => i + 1));
}, 60_000);

test("Codex is added to the same computer, and a deleted session does not come back", async () => {
  expect((await connect("maya", home, "codex", true)).text).toContain("Claude Code and Codex");
  const report = await find("maya", "Write the weekly report"); expect(report).toMatchObject({ kind: "codex", folder: "reports", state: "past" });
  expect((await call("maya", "/computers")).length).toBe(1);
  // The old ones were asked for this time, so everything is saved.
  await until(() => call("maya", "/computers"), ([one]) => one.saved === 3);
  await call("maya", `/sessions/${report.id}`, "DELETE");
  appendFileSync(codexFile(home), lines([event({ type: "agent_message", message: "More" })])); await Bun.sleep(7000);
  const after = await sessions("maya"); expect([...after.running, ...after.past].some((one: any) => one.kind === "codex")).toBe(false);
  expect((await raw("maya", `/sessions/${report.id}`)).status).toBe(404);
}, 60_000);

test("a file that is gone keeps what was saved, a shorter file is read again", async () => {
  rmSync(claudeFile(home, "old-one")); writeFileSync(claudeFile(home, "now-one"), lines([said("A new start")]));
  await until(() => call("maya", `/sessions/${id}`), (data) => String(words(data)) === "you: A new start");
  await Bun.sleep(6000);
  const old = await find("maya", "Landing page texts"); expect((await call("maya", `/sessions/${old.id}`)).items.length).toBe(2);
}, 40_000);

test("disconnecting stops the helper, removes its key and keeps what was saved", async () => {
  const [computer] = await call("maya", "/computers"), child = helpers[0]!;
  await call("maya", `/computers/${computer.id}/codex`, "DELETE"); expect((await call("maya", "/computers"))[0].kinds).toEqual(["claude"]);
  await call("maya", `/computers/${computer.id}/claude`, "DELETE");
  await until(() => child.exitCode, (code) => code === 0);
  expect(JSON.parse(readFileSync(join(home, ".koup/computer.json"), "utf8")).token).toBeUndefined();
  const left = await sessions("maya"); expect([left.connected, left.running.length, left.past.length]).toEqual([false, 0, 2]);
  await call("maya", `/computers/${computer.id}/saved`, "DELETE");
  expect(await call("maya", "/computers")).toEqual([]); expect(existsSync(claudeFile(home, "now-one"))).toBe(true);
}, 40_000);
