import { afterAll, beforeAll, expect, test } from "bun:test";
import { startKoup } from "./fake-hermes.ts";

// Group chats: who answers, what each bot knows, and who can see what.
let koup: Awaited<ReturnType<typeof startKoup>>, ads = "", sales = "", group = "";
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
const raw = (who: string, path: string, method = "GET", body?: unknown) => fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who]! }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) });
const call = async (who: string, path: string, method = "GET", body?: unknown) => { const response = await raw(who, path, method, body); if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`); return await response.json() as any; };
const until = async <T>(look: () => Promise<T>, right: (value: T) => unknown, seconds = 20) => { let value: T; for (let i = 0; i < seconds * 10; i++) { value = await look(); if (right(value)) return value; await Bun.sleep(100); } throw new Error(`Waited too long: ${JSON.stringify(value!)}`); };
const view = (who: string, id = group) => call(who, `/groups/${id}`);
/** Writes and waits until no bot works any more. */
const say = async (who: string, text: string, files: string[] = [], id = group) => { const got = await call(who, `/groups/${id}/messages`, "POST", { text, files, model: "gpt-6.2-sol", effort: "medium" }); await Bun.sleep(150); return { ...got, ...await until(() => view(who, id), (now) => !now.live.length) }; };
const lines = (now: any) => now.items.map((item: any) => `${item.name}: ${item.text}`);

beforeAll(async () => {
  koup = await startKoup(5220);
  for (const who of ["olga", "maya", "ben"]) { cookies[who] = (await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0]!; ids[who] = (await call(who, "/me")).id; }
  ads = (await call("olga", "/bots", "POST", { name: "Ads Bot", job: "Look after the ads.", people: [ids.maya, ids.ben] })).id;
  sales = (await call("olga", "/bots", "POST", { name: "Sales Bot", job: "Look after the sales.", people: [ids.maya] })).id;
}, 60_000);
afterAll(() => koup?.stop());

test("a bot joins only with people it is shared with", async () => {
  const refused = await raw("maya", "/groups", "POST", { name: "Team", people: [ids.ben], bots: [ads, sales] });
  expect([refused.status, (await refused.json() as any).error]).toEqual([400, "Sales Bot is not shared with Ben. Share it first, or leave one of them out."]);
  group = (await call("maya", "/groups", "POST", { name: "Team", people: [ids.olga], bots: [ads, sales] })).id;
  expect((await call("olga", "/side")).groups.map((row: any) => row.name)).toEqual(["Team"]);
  expect((await call("ben", "/side")).groups).toEqual([]);
  expect((await raw("ben", `/groups/${group}`)).status).toBe(404);
  expect((await raw("ben", `/groups/${group}/messages`, "POST", { text: "hi", model: "gpt-6.2-sol", effort: "medium" })).status).toBe(404);
}, 30_000);

test("only the bot that is named answers, and it knows what was written before", async () => {
  const first = await say("maya", "Good morning everyone");
  expect([first.asked, first.items.length]).toEqual([0, 1]);
  const now = await say("olga", "ads bot, input");
  expect([now.asked, now.items.at(-1).from]).toEqual([1, ads]);
  for (const part of ["Message from Olga (manages you).", 'the group chat "Team" with Maya, Olga and the bots Sales Bot', "Maya: Good morning everyone"]) expect(now.items.at(-1).text).toContain(part);
  // The next message goes on with the same bot, and nothing is told twice.
  const next = await say("olga", "input");
  expect(next.items.at(-1).from).toBe(ads);
  expect(next.items.at(-1).text).not.toContain("Good morning everyone");
  // A message to a person is for no bot.
  expect(await say("olga", "@Maya thank you")).toMatchObject({ asked: 0, toPerson: true });
  expect((await say("maya", "@all say here")).items.slice(-2).map((item: any) => item.from).sort()).toEqual([ads, sales].sort());
}, 40_000);

test("a bot asks another bot with its name, and silence is not shown", async () => {
  const now = await say("maya", "@Ads Bot say (at)Sales Bot say all sold"), all = await until(() => view("maya"), (value) => lines(value).at(-1) === "Sales Bot: all sold");
  expect(lines(all).slice(-3)).toEqual(["Maya: @Ads Bot say (at)Sales Bot say all sold", "Ads Bot: @Sales Bot say all sold", "Sales Bot: all sold"]);
  const before = all.items.length;
  expect((await say("maya", "@Ads Bot say [SILENT]")).items.length).toBe(before + 1);
  expect(now.asked).toBe(1);
}, 40_000);

test("a bot that asks another bot with the tool does it in the group, and hears the answer", async () => {
  const before = (await view("maya")).items.length;
  await say("maya", `@Ads Bot do messages ${JSON.stringify({ action: "send", to: "Sales Bot", message: "say all sold" })}`);
  const now = await until(() => view("maya"), (value) => !value.live.length && value.items.length >= before + 5);
  const got = lines(now).slice(before);
  expect(got[1]).toBe("Ads Bot: @Sales Bot say all sold"); expect(got).toContain("Sales Bot: all sold");
  // Once when the tool was done, and once for the answer.
  expect(got.filter((line: string) => line.startsWith("Ads Bot:")).length).toBe(3);
}, 40_000);

test("files reach the bot, and only members open them", async () => {
  const form = new FormData(); form.set("file", new File(["a,b"], "leads.csv"));
  const { path } = await call("maya", "/files", "POST", form), now = await say("maya", "@Sales Bot please look input", [path]);
  expect(now.items.find((item: any) => item.from === sales && item.text.includes("please look")).text).toMatch(/\/workspace\/uploads\/leads-/);
  const link = (who: string, from: string, name: string) => raw(who, `/files?path=${encodeURIComponent(name)}&person=${from}&group=${group}`);
  expect(await (await link("olga", ids.maya!, path)).text()).toBe("a,b");
  expect([(await link("ben", ids.maya!, path)).status, (await link("olga", ids.maya!, "/workspace/uploads/other.csv")).status]).toEqual([404, 404]);
}, 40_000);

test("what a bot makes in a group is for the group", async () => {
  const now = await say("maya", `@Ads Bot do artifact ${JSON.stringify({ action: "show", title: "Plan", kind: "page", html: "<h1>Plan</h1>" })}`), ref = now.items.at(-1).artifacts[0];
  expect((await view("olga")).artifacts.map((item: any) => item.title)).toEqual(["Plan"]);
  // Ben can use the bot, but he is not in the group.
  expect((await call("ben", `/bots/${ads}/artifacts`))).toEqual([]);
  expect((await raw("ben", `/artifacts/${ref.id}`)).status).toBe(404);
}, 40_000);

test("the chats behind a group stay out of the bot's own lists", async () => {
  for (const who of ["olga", "maya", "ben"]) expect((await call(who, `/main?bot=${ads}`)).others.filter((row: any) => row.title === "Team")).toEqual([]);
}, 20_000);

test("bots that go on without a person stop and ask, and one yes lets them go on", async () => {
  const before = (await view("maya")).items.length;
  await call("maya", `/groups/${group}/messages`, "POST", { text: "@Ads Bot swap Ads Bot and Sales Bot", files: [], model: "gpt-6.2-sol", effort: "medium" });
  const now = await until(() => view("olga"), (value) => value.held && !value.live.length, 40);
  // Her message, the first answer and ten that were handed on.
  expect(now.items.length - before).toBe(12);
  expect((await call("olga", "/side")).groups[0].state).toBe("need");
  await Bun.sleep(1000);
  expect((await view("maya")).items.length - before).toBe(12);
  expect((await raw("ben", `/groups/${group}/go-on`, "POST", {})).status).toBe(404);
  await call("olga", `/groups/${group}/go-on`, "POST", {});
  const later = await until(() => view("maya"), (value) => value.held && !value.live.length, 40);
  expect(lines(later)[before + 12]).toBe("Olga: Olga let the bots go on");
  expect(later.items.length - before).toBeGreaterThan(20);
  await call("maya", `/groups/${group}/stop`, "POST", {});
  expect((await view("maya")).held).toBe(false);
}, 90_000);

test("two messages right after each other reach the bot in order, each one time", async () => {
  await Promise.all(["one", "two"].map((word) => call("maya", `/groups/${group}/messages`, "POST", { text: `@Ads Bot ${word} input`, files: [], model: "gpt-6.2-sol", effort: "medium" })));
  const now = await until(() => view("maya"), (value) => !value.live.length && value.items.slice(-2).every((item: any) => item.from === ads)), got = now.items.slice(-2).map((item: any) => item.text as string);
  for (const word of ["one", "two"]) expect(got.join("\n").split(`@Ads Bot ${word} input`).length - 1).toBe(1);
}, 40_000);

test("Stop ends the work and posts nothing", async () => {
  const before = (await view("maya")).items.length;
  await call("maya", `/groups/${group}/messages`, "POST", { text: "@Ads Bot wait 5000", files: [], model: "gpt-6.2-sol", effort: "medium" });
  await until(() => view("maya"), (now) => now.live.length === 1);
  await call("maya", `/groups/${group}/stop`, "POST", {});
  const now = await until(() => view("maya"), (value) => !value.live.length);
  expect(now.items.length).toBe(before + 1);
}, 30_000);

test("members change, a bot that is no longer shared stays quiet, and the last one out ends the group", async () => {
  expect((await raw("maya", `/groups/${group}`, "PATCH", { name: "Team", people: [ids.maya, ids.olga, ids.ben], bots: [ads, sales] })).status).toBe(400);
  await call("maya", `/groups/${group}`, "PATCH", { name: "Ads team", people: [ids.maya, ids.olga, ids.ben], bots: [ads] });
  expect(lines(await view("ben")).slice(-2)).toEqual(["Maya: Maya added Ben", "Maya: Maya removed Sales Bot"]);
  expect((await raw("ben", `/groups/${group}`, "DELETE")).status).toBe(403);
  await call("olga", `/bots/${ads}/people`, "PATCH", { person: ids.ben, on: false });
  expect(lines(await say("maya", "hello")).at(-1)).toBe("Ads Bot: Ads Bot cannot answer here, because it is not shared with Ben.");
  await call("ben", `/groups/${group}/leave`, "POST", {});
  expect((await raw("ben", `/groups/${group}`)).status).toBe(404);
  expect(lines(await say("maya", "say back again")).at(-1)).toBe("Ads Bot: back again");
  await call("olga", `/groups/${group}/leave`, "POST", {}); await call("maya", `/groups/${group}/leave`, "POST", {});
  expect((await call("maya", "/side")).groups).toEqual([]);
}, 60_000);
