import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { startKoup } from "./fake-hermes.ts";

// Sharing artifacts between accounts, suggestions, the rules for Meta and Analytics, on a fake Hermes and a made-up Meta.
let koup: Awaited<ReturnType<typeof startKoup>>;
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
async function call(who: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who] ?? "" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json().catch(() => null) as any };
}
const ok = async (...args: Parameters<typeof call>) => { const { status, data } = await call(...args); if (status !== 200) throw new Error(`${args.join(" ")}: ${status} ${JSON.stringify(data)}`); return data; };
const settled = async (who: string, id: string) => { for (let i = 0; i < 100; i++) { const chat = await ok(who, `/chats/${id}`); if (!chat.live) return chat; await Bun.sleep(100); } throw new Error("no answer"); };
const say = async (who: string, text: string, more: { bot?: string; chat?: string; about?: string } = {}) => {
  const { chat, ...rest } = more, { id } = await ok(who, chat ? `/chats/${chat}/messages` : "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", ...rest });
  return settled(who, id);
};
const last = (chat: any) => chat.items.findLast((item: any) => item.type === "assistant").text as string;
const card = (chat: any) => chat.items.findLast((item: any) => item.type === "note" && item.kind === "confirm");
const doing = (tool: string, args: object) => `do ${tool} ${JSON.stringify(args)}`;
const make = async (who: string, title: string, more: { bot?: string } = {}) => (await say(who, doing("artifact", { action: "show", title, kind: "report", html: `<h1>${title}</h1><span data-koup-status="s1"></span>`, data: { n: 1 } }), more)).artifacts[0].id as string;
const share = (id: string, person: string, level: string, who = "olga") => call(who, `/artifacts/${id}/share`, "PUT", { person: ids[person], level });
const press = async (who: string, id: string, body: object) => { const { chatId } = await ok(who, `/artifacts/${id}/say`, "POST", { kind: "ask", text: "input", ...body }); return settled(who, chatId); };
const meta = (who: string, tool: string, args: object, more: { bot?: string; chat?: string } = {}, extra = {}) => say(who, doing("use_app", { app: "Test Meta", tool, arguments: args, ...extra }), more);
const rule = (person: string, actions: string[], max: number | null = null, accounts: string[] | null = null) => ok("olga", `/meta/rules/${ids[person]}`, "PUT", { actions, max, accounts });
const yes = async (who: string, chat: any, answer = true) => { await ok(who, `/notes/${card(chat).id}`, "POST", { yes: answer }); return card(await ok(who, `/chats/${chat.id}`)).data; };
let bot = "";

beforeAll(async () => {
  koup = await startKoup(4780);
  for (const who of ["olga", "maya", "ben"]) {
    const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) });
    cookies[who] = response.headers.get("set-cookie")!.split(";")[0]!;
    ids[who] = (await ok(who, "/me")).id;
  }
  bot = ids.bot = (await ok("olga", "/bots", "POST", { name: "Sales", job: "Look at the ads." })).id;
}, 60_000);
afterAll(() => koup?.stop());

test("two people who type at the same time keep what both wrote", async () => {
  const id = await make("maya", "Form"), put = (who: string, set: object, drop: string[] = []) => ok(who, `/artifacts/${id}/saved`, "PUT", { set, was: Object.fromEntries(Object.keys(set).map((key) => [key, ""])), drop });
  await share(id, "ben", "edit", "maya");
  await Promise.all([put("maya", { name: "Tint Lab" }), put("ben", { city: "Oslo" })]);
  expect((await ok("ben", `/artifacts/${id}/saved`)).saved).toEqual({ name: "Tint Lab", city: "Oslo" });
  await put("ben", {}, ["name"]);
  expect((await ok("maya", `/artifacts/${id}/saved`)).saved).toEqual({ city: "Oslo" });
  await share(id, "ben", "off", "maya");
}, 30_000);

test("an artifact shared to read can be opened and talked about, but not changed", async () => {
  const id = await make("maya", "Plan");
  expect((await call("ben", `/artifacts/${id}`)).status).toBe(404);
  expect(last(await say("ben", doing("artifact", { action: "read", id })))).toContain("no artifact with that id");
  expect((await share(id, "ben", "view", "ben")).status).toBe(404);
  expect((await share(id, "ben", "view", "maya")).status).toBe(200);
  expect((await ok("ben", "/artifacts"))[0]).toMatchObject({ id, title: "Plan", from: "Maya", mine: false, canShare: false, chatId: null });
  expect(await ok("ben", `/artifacts/${id}`)).toMatchObject({ level: "view", mine: false, canShare: false, chatId: null });
  expect((await fetch(`${koup.url}/api/artifacts/${id}/1`, { headers: { cookie: cookies.ben! } })).status).toBe(200);
  const chat = await say("ben", "input", { about: id });
  expect(last(chat)).toContain(`"Plan" (id ${id})`); expect(last(chat)).toContain("not change it");
  expect(chat.artifacts.map((item: any) => item.id)).toEqual([id]);
  expect(last(await say("ben", doing("artifact", { action: "read", id })))).toContain("read only");
  expect(last(await say("ben", doing("artifact", { action: "edit", id, data: { n: 2 } })))).toContain("read only");
  for (const [path, method, body] of [["", "PATCH", { title: "x" }], ["", "DELETE"], ["/saved", "PUT", { set: {}, was: {}, drop: [] }], ["/share", "PUT", { person: ids.ben, level: "edit" }]] as const) expect((await call("ben", `/artifacts/${id}${path}`, method, body)).status).toBe(403);
  // The artifact knows his chat, so he comes back to it. The chat of Maya is not his.
  expect((await ok("ben", `/artifacts/${id}`)).chats).toContainEqual({ id: chat.id, bot: null });
  expect((await ok("maya", `/artifacts/${id}`)).chats.some((one: any) => one.id === chat.id)).toBe(false);
  expect((await press("ben", id, {})).id).toBe(chat.id);
  // The chat Ben has about it is his own.
  expect((await call("maya", `/chats/${chat.id}`)).status).toBe(404);
  await share(id, "ben", "off", "maya");
  expect((await call("ben", `/artifacts/${id}`)).status).toBe(404);
  expect(last(await say("ben", doing("artifact", { action: "read", id }), { chat: chat.id }))).toContain("no artifact with that id");
  expect((await ok("ben", `/chats/${chat.id}`)).artifacts).toEqual([]);
}, 30_000);

test("someone who can edit changes it for everyone, and nobody overwrites the other", async () => {
  const id = await make("maya", "Costs");
  await share(id, "ben", "edit", "maya");
  expect(last(await say("ben", doing("artifact", { action: "edit", id, data: { n: 5 } })))).toContain("Maya changed this artifact meanwhile");
  await say("ben", doing("artifact", { action: "read", id }));
  expect(last(await say("ben", doing("artifact", { action: "edit", id, data: { n: 5 } })))).toContain("preview card");
  expect((await ok("maya", `/artifacts/${id}`)).versions.map((item: any) => item.by)).toEqual(["Ben", "Maya"]);
  expect(last(await say("maya", doing("artifact", { action: "edit", id, data: { n: 6 } })))).toContain("Ben changed this artifact meanwhile");
  // A small change fits into the newest version, so it needs no new look.
  expect(last(await say("maya", doing("artifact", { action: "edit", id, rows: [{ set: { n: 7 } }] })))).toContain("preview card");
  expect((await call("ben", `/artifacts/${id}`, "DELETE")).status).toBe(403);
  // Every change has the name of the account, and the agent only says what it did.
  await say("ben", doing("artifact", { action: "edit", id, changes: [{ find: "<h1>Costs</h1>", replace: "<h1>All costs</h1>" }], what: "Changed the title" }));
  await ok("maya", `/artifacts/${id}`, "PATCH", { title: "Costs 2026" });
  expect((await ok("maya", `/artifacts/${id}`)).history.map((one: any) => [one.person, one.what])).toEqual([["Maya", 'Renamed it to "Costs 2026"'], ["Ben", "Changed the title"], ["Maya", "Changed the numbers"], ["Ben", "Changed the numbers"], ["Maya", "Made it"]]);
  expect(last(await say("maya", doing("artifact", { action: "read", id })))).toContain("Ben: Changed the title");
}, 30_000);

test("a change made by only talking about an artifact is written on it too", async () => {
  const id = await make("maya", "Budget plan"); await share(id, "ben", "view", "maya");
  await ok("olga", "/meta", "PATCH", { on: true }); await rule("ben", ["read", "edit"]);
  const chat = await say("ben", "input", { about: id }), asked = await meta("ben", "ads_update_entity", { entity_id: "9001", name: "Spring offer" }, { chat: chat.id });
  await yes("ben", asked);
  expect((await ok("maya", `/artifacts/${id}`)).history[0]).toMatchObject({ person: "Ben", status: "done", item: null });
  await yes("ben", await meta("ben", "ads_update_entity", { entity_id: "9001", name: "Spring offer" }, { chat: chat.id }, { artifact: "none" }));
  expect((await ok("maya", `/artifacts/${id}`)).history.filter((one: any) => one.status === "done").length).toBe(1);
  await ok("olga", "/meta", "PATCH", { on: false }); await rule("ben", []);
}, 30_000);

test("the owner shares what an agent made with someone who cannot use the agent", async () => {
  const id = await make("olga", "Ads report", { bot });
  expect((await share(id, "maya", "view")).status).toBe(200);
  expect((await ok("maya", `/artifacts/${id}`)).maker).toBe("Sales");
  expect(await ok("maya", "/bots")).toEqual([]);
  expect((await call("maya", `/bots/${bot}`)).status).toBe(404);
  const chat = await press("maya", id, { data: { suggestion: "s1" } });
  expect(chat.bot).toBeNull();
  expect(last(chat)).toContain('clicked the suggestion "s1"');
  expect((await ok("olga", `/artifacts/${id}`)).items).toMatchObject([{ item: "s1", status: "progress", person: "Maya" }]);
  expect((await call("ben", `/artifacts/${id}/say`, "POST", { kind: "ask", text: "x" })).status).toBe(404);
}, 30_000);

test("a button writes into the chat beside the artifact, not into the one that made it first", async () => {
  const id = await make("maya", "Uploads"), first = (await ok("maya", `/artifacts/${id}`)).chatId, other = await say("maya", "hello");
  expect((await press("maya", id, { chat: other.id, text: "Upload these", data: { ads: 3 } })).id).toBe(other.id);
  expect((await ok("maya", `/chats/${first}`)).items.some((item: any) => item.text === "Upload these")).toBe(false);
  // Without an open chat it goes to the chat that changed it last.
  await say("maya", doing("artifact", { action: "edit", id, data: { n: 2 } }), { chat: other.id });
  expect((await press("maya", id, {})).id).toBe(other.id);
  // What was sent with the button reaches the agent in that chat.
  expect(last(await press("maya", id, { chat: other.id, data: { ads: 3 } }))).toContain('{"ads":3}');
  // Somebody else's chat is never used.
  const bens = await say("ben", "hello");
  expect((await press("maya", id, { chat: bens.id })).id).toBe(other.id);
}, 30_000);

test("Meta is off for everyone until the owner allows it", async () => {
  expect((await call("maya", "/meta")).status).toBe(403);
  expect((await call("maya", `/meta/rules/${ids.maya}`, "PUT", { actions: ["read"], max: null, accounts: null })).status).toBe(403);
  for (const who of ["olga", "maya"]) expect(last(await meta(who, "ads_get_ad_accounts", {}))).toContain("has no app");
  await rule("maya", ["read"]);
  expect(last(await meta("maya", "ads_get_ad_accounts", {}))).toContain("has no app");
  await ok("olga", "/meta", "PATCH", { on: true });
  expect(last(await meta("maya", "ads_get_ad_accounts", {}))).toContain("Tint Lab");
  expect(last(await meta("ben", "ads_get_ad_accounts", {}))).toContain("has no app");
  expect((await call("maya", "/apps", "POST", { name: "Mine", url: "https://mcp.facebook.com/ads" })).data.error).toContain("only be added once");
}, 30_000);

test("each right in Meta is checked by itself, and nothing happens without a yes", async () => {
  const no = async (tool: string, args: object, why: string) => { const chat = await meta("maya", tool, args); expect(last(chat)).toContain(why); expect(card(chat)).toBeUndefined(); };
  const NEW = { ad_account_id: "act_101", name: "Summer" }, spring = async () => last(await meta("maya", "ads_get_ad_entities", { ad_account_id: "act_101", entity_ids: ["9001"] }));
  await rule("maya", ["read"]);
  await no("ads_create_campaign", NEW, "not allowed this in Meta: upload");
  await rule("maya", ["read", "upload"]);
  const asked = await meta("maya", "ads_create_campaign", NEW);
  expect(card(asked).data).toMatchObject({ status: "waiting", say: ["Ad account: Tint Lab"] });
  expect((await yes("maya", asked)).status).toBe("done");
  await no("ads_create_campaign", { ...NEW, status: "ACTIVE" }, "turn on");
  // Without a maximum there is none.
  expect(card(await meta("maya", "ads_create_campaign", { ...NEW, daily_budget: 1000 })).data.say).toContain("All their daily budgets together: 10.00 USD");
  await no("ads_update_entity", { entity_id: "9001", name: "X" }, "edit");
  await no("ads_activate_entity", { entity_id: "9002" }, "turn on");
  await no("ads_create_custom_audience", { name: "x" }, "not switched on");
  // Budgets: up and down are two rights, and the maximum counts everything together.
  await rule("maya", ["read", "lower"], 100);
  await no("ads_update_entity", { entity_id: "9001", daily_budget: 6000 }, "raise budget");
  await rule("maya", ["read", "raise"], 100);
  await no("ads_update_entity", { entity_id: "9001", daily_budget: 4000 }, "lower budget");
  await no("ads_update_entity", { entity_id: "9001", daily_budget: 6000, name: "Other" }, "edit");
  await no("ads_update_entity", { entity_id: "9001", daily_budget: 6000, status: "ACTIVE" }, "turn on");
  await no("ads_update_entity", { entity_id: "9001", lifetime_budget: 6000 }, "Other kinds of budget");
  await no("ads_update_entity", { entity_id: "9001", daily_budget: 20000 }, "over the maximum");
  const raise = await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 8000 });
  expect(card(raise).data.say).toEqual(["Ad account: Tint Lab", "For: Spring offer", "All their daily budgets together: 80.00 USD of 100", "Daily budget: 50.00 USD → 80.00 USD"]);
  expect(await spring()).toContain('"daily_budget":"5000"');
  expect((await yes("maya", raise)).status).toBe("done");
  expect(await spring()).toContain('"daily_budget":"8000"');
  await no("ads_update_entity", { entity_id: "9002", daily_budget: 4000 }, "over the maximum");
  // The rules count again at the moment of the yes.
  const late = await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 9000 });
  await rule("maya", ["read"]);
  expect((await yes("maya", late)).status).toBe("blocked");
  await rule("maya", ["read", "raise"], 100);
  const two = [await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 9000 }), await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 9500 })];
  expect([(await yes("maya", two[0])).status, (await yes("maya", two[1])).why]).toEqual(["done", expect.stringContaining("changed in Meta")]);
  // Another budget only changes the total on the card. That is no reason to refuse it.
  await rule("maya", ["read", "raise"], 200);
  const other = [await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 9100 }), await meta("maya", "ads_update_entity", { entity_id: "9002", daily_budget: 3100 })];
  expect([(await yes("maya", other[0])).status, (await yes("maya", other[1])).status]).toEqual(["done", "done"]);
  // Turning something on says what it will spend.
  await rule("maya", ["read", "on"], 200);
  expect(card(await meta("maya", "ads_activate_entity", { entity_id: "9002" })).data.say).toContain("Its daily budget now: 31.00 USD");
}, 60_000);

test("a card that was being done when Koup stopped is not left hanging, and not done again", async () => {
  await rule("maya", ["read", "raise"], 200);
  const chat = await meta("maya", "ads_update_entity", { entity_id: "9001", daily_budget: 9200 }), { id } = card(chat);
  const db = new Database(`${koup.root}/koup/koup.db`); db.exec("PRAGMA busy_timeout = 3000");
  db.query("UPDATE notes SET data = json_set(data, '$.status', 'working') WHERE id = ?").run(id); db.close();
  await koup.restart();
  expect(card(await ok("maya", `/chats/${chat.id}`)).data.status).toBe("unsure");
  await call("maya", `/notes/${id}`, "POST", { yes: true });
  expect(card(await ok("maya", `/chats/${chat.id}`)).data.status).toBe("unsure");
  expect(last(await say("maya", "input", { chat: chat.id }))).toContain("Koup restarted while the app was working");
}, 30_000);

test("someone with only some ad accounts cannot reach the others", async () => {
  await rule("maya", ["read", "edit", "upload", "on"], 100, ["101"]);
  expect(last(await meta("maya", "ads_get_ad_accounts", {}))).not.toContain("Glow");
  for (const [tool, args] of [["ads_get_ad_entities", {}], ["ads_get_ad_entities", { ad_account_id: "act_202" }], ["ads_update_entity", { entity_id: "9002", name: "x" }], ["ads_activate_entity", { entity_id: "9002" }], ["ads_create_ad", { ad_account_id: "act_101", name: "x", campaign_id: "9002" }]] as const) { const chat = await meta("maya", tool, args); expect(last(chat)).toContain("Not allowed"); expect(card(chat)).toBeUndefined(); }
  expect(card(await meta("maya", "ads_update_entity", { entity_id: "9001", name: "Spring" })).data.status).toBe("waiting");
}, 30_000);

test("a picture goes to Meta with one card, only with the right to upload and in an own account", async () => {
  const link = (account = "101", name = "summer.png"): [string, object] => ["ads_create_upload_url", { ad_account_id: account, file_name: name, mime_type: "image/png", file_size: 10 }], save = (token = "good", account = "101"): [string, object] => ["ads_finalize_upload", { ad_account_id: account, completion_token: token }];
  await rule("maya", ["read"]);
  for (const step of [link(), save()]) { const chat = await meta("maya", ...step); expect([last(chat).includes("not allowed"), card(chat)]).toEqual([true, undefined]); }
  await rule("maya", ["read", "upload"], null, ["101"]);
  for (const step of [link("202"), save("good", "202")]) expect(last(await meta("maya", ...step))).toContain("may not use this ad account");
  expect(last(await meta("maya", "ads_create_upload_url", { file_name: "a.png" }))).toContain("Name the ad account");
  // The link comes at once. Saving waits for a yes, and the card names the file and the account.
  const first = await meta("maya", ...link()); expect([last(first).includes("upload.example"), card(first)]).toEqual([true, undefined]);
  const chat = await meta("maya", ...save());
  expect(card(chat).data).toMatchObject({ status: "waiting", say: ["Ad account: Tint Lab", "File: summer.png", "It is saved in the library of the ad account. This makes or starts no ad."] });
  // Another file meanwhile does not spoil the card.
  await meta("maya", ...link("101", "winter.png"));
  const done = await yes("maya", chat); expect([done.status, done.result.includes("h1")]).toEqual(["done", true]);
  const no = await meta("maya", ...save()); expect(card(no).data.say[1]).toBe("File: one of summer.png, winter.png"); expect((await yes("maya", no, false)).status).toBe("declined");
}, 60_000);

test("a suggestion from a shared report becomes a change, and everyone sees who did it", async () => {
  const id = await make("olga", "Weekly ads", { bot });
  await share(id, "maya", "view"); await share(id, "ben", "view"); await rule("maya", ["read", "on"]); await rule("ben", ["read", "on"]);
  const start = { entity_id: "9002" }, [mine, bens] = [await press("maya", id, { data: { suggestion: "s1" } }), await press("ben", id, { data: { suggestion: "s1" } })];
  const asked = await meta("maya", "ads_activate_entity", start, { chat: mine.id }, { suggestion: "s1" }), also = await meta("ben", "ads_activate_entity", start, { chat: bens.id });
  expect((await yes("maya", asked)).status).toBe("done");
  expect(await ok("ben", `/artifacts/${id}`)).toMatchObject({ items: [{ item: "s1", status: "done", person: "Maya" }], history: [{ person: "Maya", status: "done", item: "s1" }, { person: "Olga, through Sales", status: "edit", what: "Made it" }] });
  // Ben's card for the same suggestion came too late.
  expect((await yes("ben", also)).why).toContain("Maya already did this");
  expect((await ok("ben", `/artifacts/${id}`)).items[0]).toMatchObject({ status: "done", person: "Maya" });
  // The agent that made the report reads who did it, and the page carries it too.
  expect(last(await say("olga", doing("artifact", { action: "read", id }), { bot }))).toContain("- s1: done, Maya");
  expect(await (await fetch(`${koup.url}/api/artifacts/${id}/1`, { headers: { cookie: cookies.ben! } })).text()).toContain('"status":"done","person":"Maya"');
}, 40_000);

test("an agent that asks first needs a yes in Meta, and a person in its chat gives it", async () => {
  await rule("bot", ["read", "upload"]);
  const chat = await meta("olga", "ads_create_ad", { ad_account_id: "act_101", name: "New ad" }, { bot });
  expect((await yes("olga", chat)).status).toBe("done");
  const { rows } = await ok("olga", "/analytics/uploads");
  expect(rows[0]).toMatchObject({ agent: "Sales", asked: "Olga", approved: "Olga", client: "Tint Lab", status: "done", action: "upload", meta: true });
  expect(rows.some((row: any) => row.status === "blocked" && row.asked === "Maya")).toBe(true);
  expect((await call("maya", "/analytics/uploads")).status).toBe(403);
}, 30_000);

test("by itself: a bot and a person's own bot change Meta without a card, but only what they were given", async () => {
  const app = (await ok("olga", "/meta")).app.id, level = (value: string) => ok("olga", `/bots/${bot}/apps`, "PATCH", { app, level: value }), row = async () => (await ok("olga", "/meta")).agents.find((one: any) => one.id === bot);
  await rule("bot", []); await level("auto");
  expect(await row()).toMatchObject({ actions: ["read", "upload", "edit"], auto: true });
  expect((await ok("olga", `/bots/${bot}`)).apps.find((one: any) => one.id === app).level).toBe("auto");
  const made = await meta("olga", "ads_create_ad", { ad_account_id: "act_101", name: "Alone" }, { bot });
  expect([card(made), last(made).includes("Not done yet")]).toEqual([undefined, false]);
  expect((await ok("olga", "/analytics/uploads")).rows[0]).toMatchObject({ agent: "Sales", approved: "By itself", client: "Tint Lab", status: "done", action: "upload", meta: true });
  expect(last(await meta("olga", "ads_activate_entity", { entity_id: "9002" }, { bot }))).toContain("not allowed this in Meta: turn on");
  // The maximum also counts for what a bot does by itself. Going back to asking keeps the rights.
  await ok("olga", `/meta/rules/${bot}`, "PUT", { actions: ["read", "raise"], max: 100, accounts: null, auto: true });
  expect(last(await meta("olga", "ads_update_entity", { entity_id: "9002", daily_budget: 90000 }, { bot }))).toContain("over the maximum");
  await level("ask"); expect(await row()).toMatchObject({ actions: ["read", "raise"], auto: false, max: 100 });
  await ok("olga", `/meta/rules/${ids.maya}`, "PUT", { actions: ["read", "upload"], max: null, accounts: null, auto: true });
  expect(card(await meta("maya", "ads_create_campaign", { ad_account_id: "act_101", name: "Mine" }))).toBeUndefined();
}, 40_000);

test("after the last yes the bot goes on by itself, and after a no it waits", async () => {
  await rule("bot", ["read", "upload"]);
  const NEW = { ad_account_id: "act_101", name: "One" }, first = await meta("olga", "ads_create_ad", NEW, { bot }), chat = await meta("olga", "ads_create_ad", { ...NEW, name: "Two" }, { chat: first.id }), cards = chat.items.filter((item: any) => item.kind === "confirm");
  const read = () => ok("olga", `/chats/${chat.id}`), gone = (now: any) => now.items.filter((item: any) => item.talk?.kind === "go").length, press = (id: string, yes: boolean) => ok("olga", `/notes/${id}`, "POST", { yes });
  await press(cards[0].id, true); await Bun.sleep(500); expect(gone(await read())).toBe(0);
  await press(cards[1].id, true);
  let now = await read(); for (let i = 0; i < 60 && (now.live || !gone(now)); i++) { await Bun.sleep(200); now = await read(); }
  expect([gone(now), now.items.at(-1).type]).toEqual([1, "assistant"]);
  const no = await meta("olga", "ads_create_ad", NEW, { chat: chat.id }); await press(no.items.findLast((item: any) => item.kind === "confirm").id, false);
  await Bun.sleep(500); expect(gone(await read())).toBe(1);
}, 40_000);

test("tokens are counted for each person and chat, and stay after the chat is deleted", async () => {
  expect((await call("maya", "/analytics/tokens")).status).toBe(403);
  const chat = await say("ben", "count me"), of = async () => { const all = await ok("olga", "/analytics/tokens?days=7"); return { ben: all.who.find((one: any) => one.name === "Ben"), chat: all.chats.find((one: any) => one.id === chat.id), days: all.days.length }; };
  const before = await of();
  expect(before.chat).toMatchObject({ title: "count me", used: 1000, cached: 4000 });
  expect(before.days).toBe(7);
  expect((await call("maya", `/people/${ids.ben}/tokens`)).status).toBe(403);
  expect((await ok("olga", `/people/${ids.ben}/tokens?days=7`)).who).toMatchObject([{ name: "Ben", used: before.ben.used }]);
  await ok("ben", `/chats/${chat.id}`, "DELETE");
  const after = await of();
  expect([after.ben.used, after.chat.title]).toEqual([before.ben.used, "Deleted chat"]);
}, 30_000);

test("the owner adds a person with an email address and a password, and they can log in", async () => {
  const add = (email: string) => call("olga", "/people", "POST", { name: "Nina", email, password: "first-password" }), login = (password: string) => fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: "nina.koup@gmail.com", password }) }).then((response) => response.status);
  expect((await add("nina.koup@gmial.com")).data.error).toBe("Did you mean nina.koup@gmail.com?");
  expect((await add("nina")).data.error).toBe("Add a real email address.");
  expect((await add("Nina.Koup@gmail.com")).status).toBe(200);
  expect([await login("first-password"), await login("wrong-password")]).toEqual([200, 401]);
  expect((await add("nina.koup@gmail.com")).data.error).toContain("already uses");
}, 60_000);
