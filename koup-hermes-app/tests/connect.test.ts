import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startKoup } from "./fake-hermes.ts";

// The app connections of Hermes, with tests/fake-connect.ts in place of the real ones.
let koup: Awaited<ReturnType<typeof startKoup>>;
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
async function call(who: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who] ?? "" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json().catch(() => null) as any };
}
const ok = async (...args: Parameters<typeof call>) => { const { status, data } = await call(...args); if (status !== 200) throw new Error(`${args.join(" ")}: ${status} ${JSON.stringify(data)}`); return data; };
const say = async (who: string, text: string, bot?: string) => {
  const { id } = await ok(who, "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", ...(bot ? { bot } : {}) });
  for (let i = 0; i < 100; i++) { const chat = await ok(who, `/chats/${id}`); if (!chat.live) return { id, chat, text: chat.items.findLast((item: any) => item.type === "assistant")?.text as string, card: chat.items.findLast((item: any) => item.type === "note") }; await Bun.sleep(100); }
  throw new Error("No answer");
};
const use = (app: string, tool: string, args = {}) => `do use_app ${JSON.stringify({ app, tool, arguments: args })}`;
const file = (owner: string) => join(koup.root, "koup/connections", owner, "accounts.json"), accounts = (owner: string) => JSON.parse(readFileSync(file(owner), "utf8")) as Record<string, { app: string; status: string }>;
const finish = (owner: string, status = "active") => writeFileSync(file(owner), JSON.stringify(Object.fromEntries(Object.entries(accounts(owner)).map(([id, item]) => [id, { ...item, status }]))));
const connect = async (who: string, path: string, owner: string, app = "notion") => {
  const begun = await ok(who, path, "POST", { name: "x", url: `koup://hermes/${app}` });
  expect(begun).toMatchObject({ status: "sign_in", url: expect.stringContaining("https://sign-in.example/") });
  finish(owner);
  for (let i = 0; i < 60; i++) { if ((await ok(who, `/apps/${begun.id}/check`, "POST", {})).status === "connected") return begun.id as string; await Bun.sleep(150); }
  throw new Error("Never connected");
};

beforeAll(async () => {
  koup = await startKoup(4960);
  for (const who of ["olga", "maya", "ben"]) {
    const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) });
    cookies[who] = response.headers.get("set-cookie")!.split(";")[0]!;
  }
  for (const person of await ok("olga", "/people")) ids[person.name.toLowerCase()] = person.id;
}, 60_000);
afterAll(() => koup?.stop());

test("a person connects an app of their own, and nobody else has it", async () => {
  expect((await ok("maya", "/app-list")).map((app: any) => app.name)).toEqual(["Notion", "Gmail", "Slack"]);
  const id = await connect("maya", "/apps", ids.maya!);
  expect((await ok("maya", "/apps")).mine).toMatchObject([{ name: "Notion", status: "connected" }]);
  expect((await say("maya", use("notion", "SEARCH", { text: "plan" }))).text).toContain('"did":"SEARCH"');
  expect((await ok("ben", "/apps")).mine).toEqual([]);
  expect((await say("ben", use("notion", "SEARCH"))).text).toContain("has no app");
  for (const [path, method] of [[`/apps/${id}`, "POST"], [`/apps/${id}`, "DELETE"], [`/apps/${id}/check`, "POST"]] as const) for (const who of ["ben", "olga"]) expect((await call(who, path, method, method === "POST" ? {} : undefined)).status).toBe(404);
  expect(statSync(join(koup.root, "koup/connections")).mode & 0o077).toBe(0);
}, 30_000);
test("a change waits for a yes, also in a personal app", async () => {
  const first = await say("maya", use("notion", "ADD_PAGE", { text: "a" }));
  expect(first.text).toContain("Not done yet");
  expect(first.card).toMatchObject({ kind: "confirm", data: { app: "Notion", tool: "ADD_PAGE", status: "waiting" } });
  await ok("maya", `/notes/${first.card.id}`, "POST", { yes: true });
  expect((await ok("maya", `/chats/${first.id}`)).items.findLast((item: any) => item.type === "note").data).toMatchObject({ status: "done", result: expect.stringContaining("ADD_PAGE") });
}, 30_000);
test("each owner has an account of their own", async () => {
  await connect("ben", "/apps", ids.ben!);
  const bot = (await ok("olga", "/bots", "POST", { name: "Helper", job: "Help.", people: [ids.maya] })).id;
  await connect("olga", `/bots/${bot}/apps`, bot, "slack");
  await connect("olga", "/company", "company", "gmail");
  expect([ids.maya!, ids.ben!, bot, "company"].map((owner) => Object.values(accounts(owner)).map((item) => item.app))).toEqual([["notion"], ["notion"], ["slack"], ["gmail"]]);
  expect((await say("maya", use("slack", "SEARCH"), bot)).text).toContain('"did":"SEARCH"');
  expect((await say("maya", use("notion", "SEARCH"), bot)).text).toContain("has no app");
  expect((await call("maya", "/company", "POST", { name: "x", url: "koup://hermes/slack" })).status).toBe(403);
}, 40_000);
test("an ended sign-in is said and can be done again", async () => {
  finish(ids.ben!, "expired");
  const said = (await say("ben", use("notion", "SEARCH"))).text;
  expect(said).toContain("has ended"); expect(said).not.toContain("sign-in.example");
  const [mine] = (await ok("ben", "/apps")).mine;
  expect(mine.status).toBe("sign_in");
  expect(await ok("ben", `/apps/${mine.id}`, "POST", {})).toMatchObject({ status: "sign_in" });
  expect(Object.keys(accounts(ids.ben!)).length).toBe(1);
}, 30_000);
test("an unknown app is refused, and the agent can offer one by name", async () => {
  expect((await call("maya", "/apps", "POST", { name: "x", url: "koup://hermes/../../nope" })).status).toBe(400);
  const { card, text } = await say("maya", 'do add_app {"name":"slack"}');
  expect(card).toMatchObject({ kind: "add_app", data: { name: "Slack", url: "koup://hermes/slack" } });
  expect(text).toContain("card to connect Slack");
  expect((await say("maya", 'do add_app {"name":"Nothing"}')).text).toContain("not in the list");
}, 30_000);
test("removing an app signs out, and deleting a person removes their account", async () => {
  const [mine] = (await ok("maya", "/apps")).mine;
  await ok("maya", `/apps/${mine.id}`, "DELETE");
  expect(accounts(ids.maya!)).toEqual({});
  await ok("olga", `/people/${ids.ben}`, "DELETE", { name: "Ben" });
  expect(existsSync(join(koup.root, "koup/connections", ids.ben!))).toBe(false);
}, 60_000);
