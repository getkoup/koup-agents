import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { startKoup } from "./fake-hermes.ts";

// The owner Olga, the admin Maya and the users Ben and Cleo, and deleting a person, on a fake Hermes.
let koup: Awaited<ReturnType<typeof startKoup>>;
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
async function call(who: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who] ?? "" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json().catch(() => null) as any };
}
const ok = async (...args: Parameters<typeof call>) => { const { status, data } = await call(...args); if (status !== 200) throw new Error(`${args.join(" ")}: ${status} ${JSON.stringify(data)}`); return data; };
const login = async (who: string) => { const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) }); if (response.ok) { cookies[who] = response.headers.get("set-cookie")!.split(";")[0]!; ids[who] = (await ok(who, "/me")).id; } return response.status; };
const say = async (who: string, text: string, more: { bot?: string; chat?: string } = {}) => {
  const { chat, ...rest } = more, { id } = await ok(who, chat ? `/chats/${chat}/messages` : "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", ...rest });
  for (let i = 0; i < 100; i++) { const found = await ok(who, `/chats/${id}`); if (!found.live) return found; await Bun.sleep(100); } throw new Error("no answer");
};
const last = (chat: any) => chat.items.findLast((item: any) => item.type === "assistant").text as string;
const make = async (who: string, title: string, more: { bot?: string } = {}) => (await say(who, `do artifact ${JSON.stringify({ action: "show", title, kind: "report", html: `<h1>${title}</h1>` })}`, more)).artifacts[0].id as string;
const share = (who: string, id: string, person: string, level = "view") => ok(who, `/artifacts/${id}/share`, "PUT", { person: ids[person], level });
const FAKE = { status: 500, data: { error: "Something went wrong. Please try again." } };

beforeAll(async () => {
  koup = await startKoup(4820);
  for (const who of ["olga", "maya", "ben"]) await login(who);
  // Addresses of real providers only, so this one is written straight into the list.
  await ok("olga", "/people", "POST", { name: "Cleo", email: "cleo.koup@gmail.com", password: "test-password" });
  const db = new Database(`${koup.root}/koup/koup.db`); db.run("UPDATE users SET email = 'cleo@koup.test' WHERE email = 'cleo.koup@gmail.com'"); db.close();
  await login("cleo");
}, 90_000);
afterAll(() => koup?.stop());

test("only the owner makes someone an admin", async () => {
  expect((await call("maya", "/people")).status).toBe(403);
  for (const who of ["maya", "ben"]) expect((await call(who, `/people/${ids.maya}`, "PATCH", { admin: true })).status).toBe(403);
  await ok("olga", `/people/${ids.maya}`, "PATCH", { admin: true });
  expect((await ok("maya", "/me")).role).toBe("admin");
  expect((await call("maya", `/people/${ids.ben}`, "PATCH", { admin: true })).status).toBe(403);
  expect((await ok("olga", "/people")).map((one: any) => [one.name, one.role])).toEqual([["Olga", "owner"], ["Maya", "admin"], ["Ben", "user"], ["Cleo", "user"]]);
});

test("to an admin the owner is one more admin, and cannot be touched", async () => {
  const seen = await ok("maya", "/people");
  expect(seen.map((one: any) => [one.name, one.role])).toEqual([["Maya", "admin"], ["Olga", "admin"], ["Ben", "user"], ["Cleo", "user"]]);
  for (const path of ["/people", `/people/${ids.olga}`, "/me", "/analytics/tokens"]) expect(JSON.stringify(await ok("maya", path)).toLowerCase()).not.toContain("owner");
  expect(Object.keys(await ok("maya", `/people/${ids.olga}`))).toEqual(Object.keys(await ok("maya", `/people/${ids.ben}`)));
  for (const name of ["Olga", "wrong"]) expect(await call("maya", `/people/${ids.olga}`, "DELETE", { name })).toEqual(FAKE);
  expect(await call("olga", `/people/${ids.olga}`, "DELETE", { name: "Olga" })).toEqual(FAKE);
  expect((await call("maya", `/people/${ids.maya}`, "DELETE", { name: "Maya" })).data.error).toContain("your own account");
  expect((await ok("olga", "/me")).role).toBe("owner");
});

test("an admin adds people and sees token use, but no chats, rights or company apps", async () => {
  const chat = await say("ben", "a private title");
  const added = await ok("maya", "/people", "POST", { name: "Dora", email: "dora.koup@gmail.com", password: "test-password", role: "admin", admin: true });
  expect(added.role).toBe("user"); ids.dora = added.id;
  for (const path of ["/analytics/tokens", `/people/${ids.ben}/tokens`]) { const use = await ok("maya", path); expect(use.who.find((one: any) => one.name === "Ben").used).toBeGreaterThan(0); expect(JSON.stringify(use)).not.toContain("a private title"); }
  expect(Object.keys(await ok("maya", `/people/${ids.ben}`))).not.toContain("chats");
  for (const path of [`/people/${ids.ben}/chats/${chat.id}`, `/people/${ids.ben}/artifacts`, `/people/${ids.ben}/schedules`, "/access", "/company", "/meta", "/meta/accounts", "/analytics/uploads", "/analytics/limits", `/files?person=${ids.ben}&path=/workspace/x`]) expect([path, (await call("maya", path)).status]).toEqual([path, 403]);
  for (const [path, method, body] of [[`/people/${ids.ben}`, "PATCH", { password: "another-password", active: false }], [`/people/${ids.ben}`, "PATCH", { active: false }], [`/people/${ids.ben}`, "PATCH", { admin: true }], [`/people/${ids.olga}`, "PATCH", { password: "another-password" }], [`/people/${ids.ben}/access`, "PATCH", { app: "x", can_use: true }], [`/people/${ids.ben}/tools`, "PATCH", { tool: "web", on: false }], [`/people/${ids.ben}/memory`, "DELETE", { kind: "user", text: "x" }], ["/company", "POST", { name: "x", url: "https://x.test" }]] as const) expect([path, (await call("maya", path, method, body)).status]).toEqual([path, 403]);
  expect((await call("maya", `/chats/${chat.id}`)).status).toBe(404);
  for (const path of ["/people", `/people/${ids.ben}`, "/analytics/tokens", "/bot-choices"]) expect((await call("cleo", path)).status).toBe(403);
  expect((await call("cleo", `/people/${ids.ben}`, "DELETE", { name: "Ben" })).status).toBe(403);
}, 60_000);

test("an admin gives a person who forgot it a new password, and old logins end", async () => {
  const line = await fetch(`${koup.url}/api/events`, { headers: { cookie: cookies.cleo! } }), reader = line.body!.getReader();
  await reader.read();
  await ok("maya", `/people/${ids.cleo}`, "PATCH", { password: "another-password" });
  // The open screen hears nothing more, and the old login is gone.
  const ended = await Promise.race([(async () => { while (!(await reader.read()).done); return true; })(), Bun.sleep(5000).then(() => false)]);
  expect([ended, (await call("cleo", "/me")).status]).toEqual([true, 401]);
  const back = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: (await ok("olga", `/people/${ids.cleo}`)).email, password: "another-password" }) });
  cookies.cleo = back.headers.get("set-cookie")!.split(";")[0]!;
  expect((await call("cleo", "/me")).status).toBe(200);
}, 30_000);

let bot = "", olgas = "";
test("an admin makes agents and decides only about their own", async () => {
  olgas = (await ok("olga", "/bots", "POST", { name: "Of Olga", job: "Help." })).id;
  const choices = await ok("maya", "/bot-choices");
  // Maya may change things in the practice app, but only with a yes. Meta and the owner's own app are not offered.
  expect(choices.apps.map((app: any) => [app.name, app.levels])).toEqual([["Meta Ads (practice)", ["off", "read", "ask"]]]);
  expect(choices.people.map((one: any) => one.name)).toEqual(["Ben", "Cleo", "Dora", "Olga"]);
  const app = choices.apps[0].id;
  bot = (await ok("maya", "/bots", "POST", { name: "Of Maya", job: "Help.", apps: [{ id: app, level: "auto" }], people: [ids.ben] })).id;
  expect(await ok("maya", `/bots/${bot}`)).toMatchObject({ manage: true, apps: [{ name: "Meta Ads (practice)", level: "off" }] });
  expect((await call("maya", `/bots/${bot}/apps`, "PATCH", { app, level: "auto" })).status).toBe(403);
  await ok("maya", `/bots/${bot}/apps`, "PATCH", { app, level: "ask" });
  const all = (await ok("olga", `/bots/${bot}`)).apps as any[];
  for (const other of all.filter((one) => one.id !== app)) expect((await call("maya", `/bots/${bot}/apps`, "PATCH", { app: other.id, level: "read" })).status).toBe(404);
  // The agent of somebody else.
  expect((await ok("maya", "/bots")).map((one: any) => one.name)).toEqual(["Of Maya"]);
  expect((await call("maya", `/bots/${olgas}`, "PATCH", { job: "x" })).status).toBe(404);
  await ok("olga", `/bots/${olgas}/people`, "PATCH", { person: ids.maya, on: true });
  expect(await ok("maya", `/bots/${olgas}`)).toMatchObject({ manage: false });
  expect((await ok("maya", `/bots/${olgas}`)).people).toBeUndefined();
  for (const [path, body] of [["", { job: "x" }], ["/people", { person: ids.ben, on: true }], ["/apps", { app, level: "read" }]] as const) expect((await call("maya", `/bots/${olgas}${path}`, "PATCH", body)).status).toBe(403);
  // The owner decides about every agent, and only the owner reads private chats with it.
  await ok("olga", `/bots/${bot}`, "PATCH", { job: "Help people." });
  const chat = await say("ben", "secret", { bot });
  expect(JSON.stringify(await ok("maya", `/bots/${bot}`))).not.toContain(chat.id);
  expect((await call("maya", `/bots/${bot}/chats/${chat.id}`)).status).toBe(403);
  expect((await ok("olga", `/bots/${bot}/chats/${chat.id}`)).title).toBe("secret");
  expect(last(await say("maya", "input", { bot }))).toContain("Message from Maya (manages you).");
  expect(last(await say("maya", "input", { bot: olgas }))).toContain("Message from Maya.");
  expect(last(await say("ben", "input", { bot }))).toContain("Message from Ben.");
}, 60_000);

test("an admin's own agent can prepare a new agent, and a user's cannot", async () => {
  expect(last(await say("cleo", 'do bots {"action":"list"}'))).toContain("cannot make or manage agents");
  expect(last(await say("maya", 'do bots {"action":"list"}'))).not.toContain("My own app");
  expect(last(await say("maya", `do bots ${JSON.stringify({ action: "create", name: "Third", job: "Help.", apps: [{ app: "Meta Ads (practice)", changes: "auto" }] })}`))).toContain("only: read, ask");
  const chat = await say("maya", `do bots ${JSON.stringify({ action: "create", name: "Third", job: "Help.", people: ["Ben"] })}`), note = chat.items.findLast((item: any) => item.kind === "new_bot");
  await ok("maya", `/notes/${note.id}`, "POST", { yes: true });
  expect((await ok("maya", "/bots")).map((one: any) => one.name)).toEqual(["Of Maya", "Of Olga", "Third"]);
}, 60_000);

test("deleting a person removes what is theirs and keeps what others use", async () => {
  const profile = (await ok("olga", `/people/${ids.maya}`)).profile as string, folder = `${koup.root}/data/profiles/${profile}`;
  expect(existsSync(folder)).toBe(true);
  const shared = await make("maya", "For Ben"), own = await make("maya", "Only mine"), bens = await make("ben", "Of Ben");
  await share("maya", shared, "ben", "edit"); await share("ben", bens, "maya", "edit");
  await say("maya", `do artifact ${JSON.stringify({ action: "read", id: bens })}`); await say("maya", `do artifact ${JSON.stringify({ action: "edit", id: bens, changes: [{ find: "Of Ben", replace: "Ours" }], what: "New title" })}`);
  await say("maya", "task Daily");
  const mine = await say("maya", "my own chat"), privately = await say("maya", "private with the agent", { bot: olgas }), used = (await ok("olga", "/analytics/tokens")).who.find((one: any) => one.name === "Maya").used;
  expect((await call("olga", `/people/${ids.maya}`, "DELETE", { name: "Mia" })).data.error).toContain("not the same");
  expect((await ok("maya", "/me")).name).toBe("Maya");
  // Also while the agent is still answering.
  await ok("maya", "/chats", "POST", { text: "wait 60000", model: "gpt-6.2-sol", effort: "low" });
  await ok("olga", `/people/${ids.maya}`, "DELETE", { name: "maya " });

  expect((await call("maya", "/me")).status).toBe(401);
  expect(await login("maya")).toBe(401);
  expect((await ok("olga", "/people")).map((one: any) => one.name)).toEqual(["Olga", "Ben", "Cleo", "Dora"]);
  expect(existsSync(folder)).toBe(false);
  expect([...koup.fake.chats.keys()].some((key) => key.endsWith(privately.id))).toBe(false);
  // The shared one is Olga's now. Ben still has it, and the names in it stayed.
  expect(await ok("ben", `/artifacts/${shared}`)).toMatchObject({ level: "edit", maker: "Olga", history: [{ person: "Maya", what: "Made it" }] });
  expect((await ok("olga", "/artifacts")).find((one: any) => one.id === shared)).toMatchObject({ mine: true });
  expect((await ok("olga", `/artifacts/${shared}`)).versions[0].by).toBe("Maya");
  expect((await ok("ben", `/artifacts/${bens}`)).history[0]).toMatchObject({ person: "Maya", what: "New title" });
  expect((await call("olga", `/artifacts/${own}`)).status).toBe(404);
  // Ben keeps Maya's agent, and the owner decides about it.
  expect((await ok("ben", "/bots")).map((one: any) => one.name)).toEqual(["Of Maya", "Third"]);
  expect((await ok("olga", `/bots/${bot}`)).manage).toBe(true);
  expect((await ok("olga", "/analytics/tokens")).who.find((one: any) => one.name === "Maya (deleted)").used).toBeGreaterThanOrEqual(used);
  const db = new Database(`${koup.root}/koup/koup.db`, { readonly: true }), count = (sql: string) => (db.query(sql).get() as { n: number }).n;
  for (const sql of [`SELECT COUNT(*) AS n FROM chats WHERE id IN ('${mine.id}', '${privately.id}') OR user_id = '${ids.maya}' OR person_id = '${ids.maya}'`, `SELECT COUNT(*) AS n FROM schedules WHERE user_id = '${ids.maya}'`, `SELECT COUNT(*) AS n FROM bots WHERE made_by = '${ids.maya}'`, "SELECT COUNT(*) AS n FROM pragma_foreign_key_check"]) expect([sql, count(sql)]).toEqual([sql, 0]);
  db.close();
  // Nothing brings the folder back, also not a restart.
  await koup.restart();
  expect(readdirSync(`${koup.root}/data/profiles`)).not.toContain(profile);
  expect((await ok("ben", `/artifacts/${shared}`)).title).toBe("For Ben");
}, 120_000);

test("an admin deletes a user and another admin, and the email can be used again", async () => {
  for (const who of ["ben", "cleo"]) await ok("olga", `/people/${ids[who]}`, "PATCH", { admin: true });
  await ok("ben", `/people/${ids.dora}`, "DELETE", { name: "Dora" });
  await ok("ben", `/people/${ids.cleo}`, "DELETE", { name: "Cleo" });
  expect((await ok("olga", "/people")).map((one: any) => one.name)).toEqual(["Olga", "Ben"]);
  expect((await ok("ben", "/people", "POST", { name: "Dora", email: "dora.koup@gmail.com", password: "test-password" })).name).toBe("Dora");
  // No admin any more: the page closes, and agents they made are still theirs to use.
  const mine = (await ok("ben", "/bots", "POST", { name: "Of Ben", job: "Help." })).id;
  await ok("olga", `/people/${ids.ben}`, "PATCH", { admin: false });
  expect((await call("ben", "/people")).status).toBe(403);
  expect((await ok("ben", `/bots/${mine}`)).manage).toBe(false);
}, 90_000);
