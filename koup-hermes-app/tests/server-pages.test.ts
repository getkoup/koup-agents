import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { startKoup } from "./fake-hermes.ts";

// The pages about the server: connecting ChatGPT, the limits of the terminals, and what open tabs hear when Koup stops. On a fake Hermes.
let koup: Awaited<ReturnType<typeof startKoup>>, box = "";
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
async function call(who: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who] ?? "" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json().catch(() => null) as any };
}
const docker = (...args: string[]) => Bun.spawnSync(["docker", ...args], { stdout: "pipe", stderr: "ignore" });
const token = (days: number, name: string) => `x.${Buffer.from(JSON.stringify({ exp: Math.round(Date.now() / 1000) + days * 86_400, name })).toString("base64url")}.x`;
const profile = (name: string) => readdirSync(`${koup.root}/data/profiles`).find((one) => one.startsWith(`koup-${name}-`))!;
const limits = (name: string) => { const { terminal } = parse(readFileSync(`${koup.root}/data/profiles/${profile(name)}/config.yaml`, "utf8")); return [terminal.container_cpu, terminal.container_memory]; };
const hasImage = docker("image", "inspect", "koup-agents-sandbox:1").exitCode === 0;

beforeAll(async () => {
  koup = await startKoup(4940);
  for (const who of ["olga", "maya"]) { const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) }); cookies[who] = response.headers.get("set-cookie")!.split(";")[0]!; ids[who] = (await response.json() as any).id; }
}, 90_000);
afterAll(() => { if (box) docker("rm", "-f", box); koup?.stop(); });

test("only the owner sees the pages of the server", async () => {
  for (const path of ["/chatgpt", "/power", "/power/now"]) expect((await call("maya", path)).status).toBe(403);
  expect((await call("maya", "/power", "PUT", { cpu: 1, ram: 1 })).status).toBe(403);
  expect((await call("maya", "/chatgpt", "POST", {})).status).toBe(403);
});

test("ChatGPT is connected with a code, and the old sign-in goes when the new one works", async () => {
  expect((await call("olga", "/chatgpt")).data).toMatchObject({ connected: false, signIn: null });
  const started = (await call("olga", "/chatgpt", "POST", {})).data;
  expect(started.signIn).toEqual({ code: "TEST-12345", url: "https://auth.openai.com/codex/device", state: "waiting", error: null });
  const save = (id: string, days: number, refresh: string) => writeFileSync(`${koup.root}/allow`, JSON.stringify({ credential_pool: { "openai-codex": [{ id, access_token: token(days, id), refresh_token: refresh }] } }));
  const wait = async () => { for (let i = 0; i < 50; i++) { const { data } = await call("olga", "/chatgpt"); if (data.signIn?.state === "done") return data; await Bun.sleep(100); } throw new Error("not done"); };
  save("first", 10, "");
  expect(await wait()).toMatchObject({ connected: true, renews: false });
  // It cannot renew itself, so the overview says when it ends.
  expect((await call("olga", "/me")).data.loginEnds).toBeGreaterThan(Date.now() + 9 * 86_400_000);
  await call("olga", "/chatgpt", "POST", {}); save("second", 10, "r");
  const now = await wait();
  expect(now).toMatchObject({ connected: true, renews: true });
  expect((await call("olga", "/me")).data.loginEnds).toBeNull();
  for (let i = 0; i < 30 && !existsSync(`${koup.root}/removed`); i++) await Bun.sleep(100);
  expect(readFileSync(`${koup.root}/removed`, "utf8")).toBe("first\n");
  expect(JSON.stringify(now)).not.toContain(token(10, "second").slice(2, 30));
});

test("a sign-in can be cancelled", async () => {
  await call("olga", "/chatgpt", "POST", {}); await call("olga", "/chatgpt", "DELETE");
  expect((await call("olga", "/chatgpt")).data.signIn).toBeNull();
});

test("everyone has the same limit until someone gets their own", async () => {
  const cores = (await call("olga", "/power")).data.cores, cpu = Math.min(3, cores);
  expect(limits("maya")).toEqual([cpu, 3072]);
  expect((await call("olga", "/power", "PUT", { cpu: 1, ram: 2 })).status).toBe(200);
  expect((await call("olga", `/power/${ids.maya}`, "PUT", { cpu: 2, ram: null })).status).toBe(200);
  expect([limits("olga"), limits("maya")]).toEqual([[1, 2048], [2, 2048]]);
  expect((await call("olga", "/power", "PUT", { cpu: cores + 1, ram: 2 })).status).toBe(400);
  expect((await call("olga", `/power/${ids.maya}`, "PUT", { cpu: null, ram: null })).status).toBe(200);
  expect(limits("maya")).toEqual([1, 2048]);
});

test.skipIf(!hasImage)("a terminal that runs gets the new limit without a restart", async () => {
  box = docker("run", "-d", "--label", `hermes-profile=${profile("maya")}`, "koup-agents-sandbox:1", "sleep", "120").stdout.toString().trim();
  expect((await call("olga", `/power/${ids.maya}`, "PUT", { cpu: 0.5, ram: 0.5 })).status).toBe(200);
  expect(docker("inspect", box, "--format", "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.State.Running}} {{.RestartCount}}").stdout.toString().trim()).toBe("500000000 536870912 true 0");
  expect((await call("olga", "/power/now")).data.use[ids.maya!].ram).toBeGreaterThan(0);
});

test("a new person gets exactly the apps that were ticked, for reading only", async () => {
  const apps = (await call("olga", "/company")).data as { id: string; name: string }[], id = (name: string) => apps.find((app) => app.name === name)!.id;
  const person = { name: "Cleo", email: "cleo.koup.test@gmail.com", password: "test-password" };
  const made = await call("olga", "/people", "POST", { ...person, apps: [id("Meta Ads (practice)"), id("Test Meta"), "not-an-app"] });
  expect(made.status).toBe(200);
  const rights = (await call("olga", "/people")).data.find((one: any) => one.id === made.data.id).apps;
  expect(rights[id("Meta Ads (practice)")]).toMatchObject({ can_use: 1, can_change: 0 });
  // Meta is switched off for everyone here, so its own list says what was given.
  expect((await call("olga", "/meta")).data.people.find((one: any) => one.id === made.data.id).actions).toEqual(["read"]);
  const none = await call("olga", "/people", "POST", { ...person, name: "Dan", email: "dan.koup.test@gmail.com" });
  for (const right of Object.values((await call("olga", "/people")).data.find((one: any) => one.id === none.data.id).apps) as any[]) expect(right.can_use).toBeFalsy();
  // An admin adds people, but does not choose their apps.
  await call("olga", `/people/${ids.maya}`, "PATCH", { admin: true });
  expect((await call("maya", "/people", "POST", { ...person, name: "Eva", email: "eva.koup.test@gmail.com", apps: [id("Test Meta")] })).status).toBe(403);
}, 60_000);

test("Windsor and GHL say what is wrong without a key, and never the key", async () => {
  const { windsor, ghl } = await import("../src/windsor-ghl.ts"), { config } = await import("../src/config.ts"), file = config.liveEnvFile;
  config.liveEnvFile = "/nonexistent";
  for (const app of [windsor, ghl]) {
    expect(app.tools.every((tool) => !tool.changes)).toBe(true);
    const answer = await app.call("clients", {});
    expect(answer).toMatchObject({ isError: true }); expect(answer.content[0]!.text).toMatch(/could not be reached right now/);
  }
  config.liveEnvFile = file;
});

test("trying many names from one place is stopped", async () => {
  const attempt = (i: number, from: string) => fetch(`${koup.url}/api/login`, { method: "POST", headers: { "x-forwarded-for": from }, body: JSON.stringify({ email: `nobody${i}@koup.test`, password: "wrong" }) }).then((response) => response.status);
  for (let i = 0; i < 50; i++) expect(await attempt(i, "203.0.113.9")).toBe(401);
  expect(await attempt(51, "203.0.113.9")).toBe(429);
  expect(await attempt(51, "203.0.113.10")).toBe(401);
}, 60_000);

test("open tabs hear that Koup stops, and then see another one", async () => {
  const boot = async () => ((await (await fetch(`${koup.url}/api/health`)).json()) as any).boot, before = await boot();
  const events = await fetch(`${koup.url}/api/events`, { headers: { cookie: cookies.olga! } }), reader = events.body!.getReader();
  let heard = "";
  const reading = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; heard += new TextDecoder().decode(value); } } catch { /* Koup is gone */ } })();
  await Bun.sleep(200);
  expect(heard).toContain(before);
  koup.signal("SIGTERM"); await reading;
  expect(heard).toContain('"type":"updating"');
  await koup.restart();
  expect(await boot()).not.toBe(before);
}, 30_000);
