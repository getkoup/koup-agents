import { afterAll, beforeAll, expect, test } from "bun:test";
import { startKoup } from "./fake-hermes.ts";

// The whole app runs against a fake Hermes in an empty temp folder.
let koup: Awaited<ReturnType<typeof startKoup>>;
const cookies: Record<string, string> = {};
async function call(who: string, path: string, method = "GET", body?: unknown) {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who] ?? "" }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) });
  return { status: response.status, data: await response.json().catch(() => null) as any };
}
const ok = async (...args: Parameters<typeof call>) => { const { status, data } = await call(...args); if (status !== 200) throw new Error(`${args.join(" ")}: ${status} ${JSON.stringify(data)}`); return data; };
const until = async <T>(look: () => Promise<T | undefined | null | false>, what: string): Promise<T> => { for (let i = 0; i < 100; i++) { const found = await look(); if (found) return found; await Bun.sleep(150); } throw new Error(`Waited too long for ${what}`); };
const say = async (who: string, text: string, to: { bot?: string; chat?: string } = {}) => {
  const { id } = await ok(who, to.chat ? `/chats/${to.chat}/messages` : "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", ...(to.bot ? { bot: to.bot } : {}) });
  return until(async () => { const chat = await ok(who, `/chats/${id}`); return !chat.live && chat; }, "an answer");
};
const card = (chat: any, kind: string) => chat.items.findLast((item: any) => item.type === "note" && item.kind === kind);
const lastText = (chat: any) => chat.items.findLast((item: any) => item.type === "assistant").text as string;
const UPLOAD = { app: "Meta Ads", tool: "upload_ad", arguments: { campaign_id: "p1", name: "a", headline: "b", text: "c" } };
let bot = "", meta = "", own = "", maya = "", ben = "";

beforeAll(async () => {
  koup = await startKoup(4700);
  for (const who of ["olga", "maya", "ben"]) {
    const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) });
    cookies[who] = response.headers.get("set-cookie")!.split(";")[0]!;
  }
  const choices = await ok("olga", "/bot-choices");
  [meta, own] = ["Meta Ads (practice)", "My own app"].map((name) => choices.apps.find((app: any) => app.name === name).id) as [string, string];
  [maya, ben] = ["Maya", "Ben"].map((name) => choices.people.find((person: any) => person.name === name).id) as [string, string];
  bot = (await ok("olga", "/bots", "POST", { name: "Helper", job: "Watch the ads.", apps: [{ id: meta, level: "read" }], people: [maya] })).id;
}, 60_000);
afterAll(() => koup?.stop());

test("only the owner makes and changes bots, and only chosen people see them", async () => {
  expect((await call("maya", "/bots", "POST", { name: "x", job: "y" })).status).toBe(403);
  expect((await call("maya", `/bots/${bot}`, "PATCH", { job: "z" })).status).toBe(403);
  expect((await ok("maya", "/bots")).length).toBe(1);
  expect(await ok("ben", "/bots")).toEqual([]);
  for (const path of [`/bots/${bot}`, `/bots/${bot}/schedules`, `/bots/${bot}/artifacts`, `/commands?bot=${bot}`]) expect((await call("ben", path)).status).toBe(404);
  expect((await call("ben", "/chats", "POST", { text: "hi", model: "gpt-6.2-sol", effort: "low", bot })).status).toBe(404);
  const view = await ok("maya", `/bots/${bot}`);
  expect([view.people, view.others]).toEqual([undefined, undefined]);
});
test("a bot is not a person and cannot log in", async () => {
  expect((await ok("olga", "/people")).map((person: any) => person.name).sort()).toEqual(["Ben", "Maya", "Olga"]);
  expect((await call("olga", `/people/${bot}`)).status).toBe(404);
});
test("a bot knows its job and who writes", async () => {
  expect(lastText(await say("maya", "instructions", { bot }))).toContain("Watch the ads.");
  const chat = await say("maya", "input", { bot });
  expect(lastText(chat)).toContain("Message from Maya.");
  expect(chat.items[0]).toMatchObject({ text: "input", from: "Maya" });
  expect(lastText(await say("olga", "input", { bot }))).toContain("Message from Olga (manages you).");
});
test("private chats with a bot stay private, and the owner can read them", async () => {
  const chat = await say("maya", "hello", { bot });
  await ok("olga", `/bots/${bot}/people`, "PATCH", { person: ben, on: true });
  expect((await call("ben", `/chats/${chat.id}`)).status).toBe(404);
  expect((await ok("ben", `/bots/${bot}`)).chats).toEqual([]);
  expect((await call("ben", `/chats/${chat.id}/messages`, "POST", { text: "x", model: "gpt-6.2-sol", effort: "low" })).status).toBe(404);
  expect((await call("ben", `/bots/${bot}/chats/${chat.id}`)).status).toBe(403);
  expect((await ok("olga", `/bots/${bot}/chats/${chat.id}`)).items.length).toBe(2);
  expect((await ok("maya", "/chats")).some((row: any) => row.id === chat.id)).toBe(false);
});
test("each task has one shared chat, and its results and artifacts reach everyone with the bot", async () => {
  const asked = await say("olga", "task Morning", { bot }), [job] = await ok("maya", `/bots/${bot}/schedules`);
  expect(job.name).toBe("Morning");
  expect(job.chatId).not.toBe(asked.id);
  const profile = [...koup.fake.jobs.keys()][0]!;
  // The artifact is made by the run itself, where there is no chat.
  const { mcp_servers } = (await import("yaml")).parse(await Bun.file(`${koup.root}/data/profiles/${profile}/config.yaml`).text());
  const made = await (await fetch(mcp_servers.koup.url, { method: "POST", headers: mcp_servers.koup.headers, body: JSON.stringify({ id: 1, method: "tools/call", params: { name: "artifact", arguments: { action: "show", title: "Daily report", kind: "report", html: "<h1>Report</h1>" } } }) })).json() as any;
  const mark = made.result.content[0].text.match(/koup_artifact:\S+/)[0];
  await koup.fake.runJob(profile, job.id, `All good.\n${mark}`);
  const chat = await until(async () => { const found = await ok("ben", `/chats/${job.chatId}`); return card(found, "schedule") && found; }, "the result");
  expect(card(chat, "schedule").data.text).toBe("All good.");
  for (const who of ["maya", "ben", "olga"]) expect((await ok(who, "/artifacts")).map((item: any) => [item.title, item.bot])).toEqual([["Daily report", "Helper"]]);
  const { id } = (await ok("ben", "/artifacts"))[0];
  expect((await call("ben", `/artifacts/${id}`, "DELETE")).status).toBe(403);
  expect((await ok("maya", `/bots/${bot}`)).unread).toBe(true);
  expect((await ok("ben", `/bots/${bot}`)).chats[0].unread).toBe(false);
  expect(lastText(await say("ben", "input", { chat: job.chatId }))).toContain("All good.");
  expect((await ok("maya", `/chats/${job.chatId}`)).items.some((item: any) => item.from === "Ben")).toBe(true);
  expect((await call("ben", `/chats/${job.chatId}`, "DELETE")).status).toBe(403);
  expect((await call("maya", `/bots/${bot}/schedules/${job.id}`, "DELETE")).status).toBe(403);
  // Taking the bot away takes everything of it away.
  await ok("olga", `/bots/${bot}/people`, "PATCH", { person: ben, on: false });
  expect(await ok("ben", "/artifacts")).toEqual([]);
  expect((await call("ben", `/artifacts/${id}`)).status).toBe(404);
  expect((await call("ben", `/artifacts/${id}/1`)).status).toBe(404);
  expect((await call("ben", `/chats/${job.chatId}`)).status).toBe(404);
}, 40_000);
test("an artifact from a private chat stays private, also after the chat is deleted", async () => {
  const chat = await say("maya", `do artifact ${JSON.stringify({ action: "show", title: "Only Maya", html: "<p>x</p>" })}`, { bot }), id = chat.artifacts[0].id;
  await ok("olga", `/bots/${bot}/people`, "PATCH", { person: ben, on: true });
  const sees = async (who: string) => (await ok(who, "/artifacts")).some((item: any) => item.id === id);
  expect([await sees("maya"), await sees("ben"), await sees("olga")]).toEqual([true, false, false]);
  await ok("maya", `/chats/${chat.id}`, "DELETE");
  expect([await sees("maya"), await sees("ben")]).toEqual([true, false]);
  expect((await call("ben", `/artifacts/${id}`)).status).toBe(404);
  await ok("olga", `/bots/${bot}/people`, "PATCH", { person: ben, on: false });
});
test("the four tool choices work: off, read, ask and by itself", async () => {
  const level = (app: string, value: string) => ok("olga", `/bots/${bot}/apps`, "PATCH", { app, level: value }), upload = `do use_app ${JSON.stringify(UPLOAD)}`;
  expect(lastText(await say("maya", upload, { bot }))).toContain("Not allowed");
  await level(meta, "ask");
  const chat = await say("maya", upload, { bot }), note = card(chat, "confirm");
  expect(note.data.status).toBe("waiting");
  expect((await call("ben", `/notes/${note.id}`, "POST", { yes: true })).status).toBe(404);
  await ok("maya", `/notes/${note.id}`, "POST", { yes: true });
  expect(card(await ok("maya", `/chats/${chat.id}`), "confirm").data.status).toBe("done");
  await level(meta, "auto");
  const alone = await say("maya", upload, { bot });
  expect(lastText(alone)).toContain("uploaded");
  expect(card(alone, "confirm")).toBeUndefined();
  await level(meta, "off");
  expect(lastText(await say("maya", upload, { bot }))).toContain("has no app");
  // The owner's own app only works for a bot when the owner lends it.
  const use = `do use_app ${JSON.stringify({ app: "My own app", tool: "list_campaigns" })}`;
  expect(lastText(await say("maya", use, { bot }))).toContain("has no app");
  await level(own, "read");
  expect(lastText(await say("maya", use, { bot }))).toContain("Spring offer");
  expect(lastText(await say("maya", use))).toContain("has no app");
}, 40_000);
test("two people at once: a card comes in the chat that asked", async () => {
  await ok("olga", `/bots/${bot}/apps`, "PATCH", { app: meta, level: "ask" });
  const [slow, asking] = await Promise.all([say("olga", "wait 1500", { bot }), say("maya", `do use_app ${JSON.stringify(UPLOAD)}`, { bot })]);
  expect(card(asking, "confirm")).toBeDefined();
  expect(card(slow, "confirm")).toBeUndefined();
});
test("only the owner can add an app to a bot from a chat", async () => {
  const chat = await say("maya", `do add_app ${JSON.stringify({ name: "New", url: "https://example.invalid/mcp" })}`, { bot });
  expect((await call("maya", `/notes/${card(chat, "add_app").id}`, "POST", { yes: true })).status).toBe(403);
});
test("the owner's own agent makes a bot with a card and passes work to it", async () => {
  expect(lastText(await say("maya", 'do bots {"action":"list"}'))).toContain("cannot make or manage agents");
  const chat = await say("olga", `do bots ${JSON.stringify({ action: "create", name: "Second", job: "Answer people.", apps: [{ app: "My own app", changes: "auto" }], people: ["Ben"], first_message: "task Hourly" })}`);
  const note = card(chat, "new_bot");
  expect(note.data).toMatchObject({ status: "waiting", people: [{ name: "Ben" }], apps: [{ name: "My own app", level: "auto" }] });
  expect((await ok("ben", "/bots")).length).toBe(0);
  await ok("olga", `/notes/${note.id}`, "POST", { yes: true });
  const [made] = await ok("ben", "/bots");
  expect(made.name).toBe("Second");
  await until(async () => (await ok("ben", `/bots/${made.id}/schedules`)).length === 1, "the first task");
  expect(lastText(await say("olga", 'do bots {"action":"tell","bot":"Second","message":"task Analysis"}'))).toContain('I made the schedule "Analysis"');
  expect((await ok("ben", `/bots/${made.id}/schedules`)).map((job: any) => job.name)).toEqual(["Hourly", "Analysis"]);
}, 40_000);
test("a bot's files and skills are its own", async () => {
  const form = new FormData(); form.set("file", new File(["a,b"], "list.csv"));
  const { path } = await ok("maya", `/files?bot=${bot}`, "POST", form);
  const get = (who: string, person = "") => fetch(`${koup.url}/api/files?path=${path}${person}`, { headers: { cookie: cookies[who]! } }).then((response) => response.status);
  expect([await get("maya", `&person=${bot}`), await get("maya"), await get("ben", `&person=${bot}`), await get("ben", `&person=${maya}`)]).toEqual([200, 404, 404, 403]);
  expect((await ok("maya", `/commands?bot=${bot}`))[0].name).not.toBe((await ok("maya", "/commands"))[0].name);
});
test("turning a bot off stops its tasks and its chats", async () => {
  await ok("olga", `/bots/${bot}`, "PATCH", { on: false });
  expect((await ok("maya", `/bots/${bot}/schedules`))[0].on).toBe(false);
  expect((await call("maya", "/chats", "POST", { text: "hi", model: "gpt-6.2-sol", effort: "low", bot })).status).toBe(400);
  await ok("olga", `/bots/${bot}`, "PATCH", { on: true });
});
test("people's own chats work as before", async () => {
  const chat = await say("maya", "input");
  expect([lastText(chat), chat.bot, chat.items[0].from]).toEqual(["input", null, undefined]);
  const made = await say("maya", "task Mine");
  expect((await ok("maya", "/schedules"))[0]).toMatchObject({ name: "Mine", chatId: made.id });
  const asked = await say("maya", `do use_app ${JSON.stringify(UPLOAD)}`);
  await ok("maya", `/notes/${card(asked, "confirm").id}`, "POST", { yes: false });
  expect(card(await ok("maya", `/chats/${asked.id}`), "confirm").data.status).toBe("declined");
  expect((await call("ben", `/chats/${chat.id}`)).status).toBe(404);
  expect((await call("olga", `/chats/${chat.id}`)).status).toBe(404);
  expect((await ok("olga", `/people/${maya}/chats/${chat.id}`)).items.length).toBe(2);
  await ok("maya", `/chats/${chat.id}`, "DELETE");
});
test("the team page shows what each agent is doing", async () => {
  const state = async () => { const { state, waiting } = (await ok("maya", "/bots")).find((row: any) => row.id === bot); return { state, waiting }; };
  // Cards of other people's private chats must not show up here.
  const asked = await say("maya", `do use_app ${JSON.stringify(UPLOAD)}`, { bot });
  expect(await state()).toEqual({ state: "need", waiting: asked.id });
  expect((await ok("olga", "/bots")).find((row: any) => row.id === bot).waiting).not.toBe(asked.id);
  for (const { id } of (await ok("maya", `/bots/${bot}`)).chats) for (const item of (await ok("maya", `/chats/${id}`)).items) if (item.kind === "confirm" && item.data.status === "waiting") await ok("maya", `/notes/${item.id}`, "POST", { yes: false });
  expect((await state()).state).toBe("idle");
  await ok("olga", `/bots/${bot}`, "PATCH", { face: "bean-3" });
  expect((await ok("maya", `/bots/${bot}`)).face).toBe("bean-3");
  expect((await call("olga", `/bots/${bot}`, "PATCH", { face: "<b>" })).status).toBe(400);
});
test("a person chooses how their own agent behaves", async () => {
  const now = await ok("ben", "/style", "PUT", { tone: "Formal", length: "Short", rules: ["Always name the client"], text: null });
  expect(now.full).toContain("Always name the client");
  expect(lastText(await say("ben", "instructions"))).toBe(now.full.trim());
  const own = await ok("ben", "/style", "PUT", { ...now, full: undefined, text: "Talk like a pirate." });
  expect(own.full).toContain("Talk like a pirate.");
  expect((await ok("maya", "/style")).rules).toEqual([]);
  await until(async () => (await Bun.file(`${koup.root}/refreshed`).text().catch(() => "")).includes("koup-ben"), "the open chats to be refreshed");
  await ok("ben", "/style", "PUT", { tone: null, length: null, rules: [], text: null });
});
test("memory can be added to, changed and deleted, within Hermes's limits", async () => {
  const texts = async () => (await ok("ben", "/memory")).entries.map((entry: any) => entry.text);
  for (const text of ["One", "Two"]) await ok("ben", "/memory", "PUT", { kind: "memory", text });
  await ok("ben", "/memory", "PUT", { kind: "memory", text: "Three", old: "One" });
  expect(await texts()).toEqual(["Three", "Two"]);
  expect((await call("ben", "/memory", "PUT", { kind: "memory", text: "Two" })).status).toBe(400);
  expect((await call("ben", "/memory", "PUT", { kind: "user", text: "x".repeat(1400) })).status).toBe(400);
  await ok("ben", "/memory", "DELETE", { kind: "memory", text: "Two" });
  expect(await texts()).toEqual(["Three"]);
  expect((await ok("maya", "/memory")).entries).toEqual([]);
});
test("a person can make, change, switch off and go back in their own skills", async () => {
  const { name } = await ok("maya", "/skills", "POST", { name: "Client Report!", description: "Weekly: numbers first", body: "Version one" });
  expect(name).toBe("client-report");
  await ok("maya", `/skills/${name}`, "PUT", { description: "Weekly report", body: "Version two" });
  expect(await ok("maya", `/skills/${name}`)).toMatchObject({ by: "you", body: "Version two", description: "Weekly report", version: 2 });
  await ok("maya", `/skills/${name}/back`, "POST", { version: 1 });
  expect(await ok("maya", `/skills/${name}`)).toMatchObject({ body: "Version one", description: "Weekly: numbers first", version: 3 });
  const commands = async () => (await ok("maya", "/commands")).some((skill: any) => skill.name === name);
  await ok("maya", `/skills/${name}`, "PATCH", { on: false });
  expect([await commands(), (await ok("maya", "/skills")).find((skill: any) => skill.name === name).on]).toEqual([false, false]);
  await ok("maya", `/skills/${name}`, "PATCH", { on: true });
  expect(await commands()).toBe(true);
  expect((await call("ben", `/skills/${name}`)).status).toBe(404);
  expect((await call("maya", `/skills/${name}/share`, "PUT", { everyone: true, people: [] })).status).toBe(403);
  expect((await call("maya", "/skills/koup-artifacts", "PUT", { description: "x", body: "x" })).status).toBe(403);
  expect((await call("maya", `/skills/${name}/file?path=${encodeURIComponent("../../../config.yaml")}`)).status).toBe(404);
  await ok("maya", `/skills/${name}`, "DELETE");
  expect((await call("maya", `/skills/${name}`)).status).toBe(404);
});
test("a shared skill reaches the others, and they get a new version only after a push", async () => {
  const { name } = await ok("olga", "/skills", "POST", { name: "Ad check", description: "Check the ads", body: "Step one" }), seen = async (who: string) => (await call(who, `/skills/${name}`)).data.body ?? null;
  expect(await seen("maya")).toBeNull();
  await ok("olga", `/skills/${name}/share`, "PUT", { everyone: false, people: [maya, bot] });
  expect([await seen("maya"), await seen("ben")]).toEqual(["Step one", null]);
  expect((await ok("maya", `/commands?bot=${bot}`)).some((skill: any) => skill.name === name)).toBe(true);
  await ok("olga", `/skills/${name}`, "PUT", { description: "Check the ads", body: "Step two" });
  expect(await seen("maya")).toBe("Step one");
  expect((await ok("olga", "/skills")).find((skill: any) => skill.name === name)).toMatchObject({ shared: 2, changed: true });
  // Choosing one more person does not push the change to the others.
  await ok("olga", `/skills/${name}/share`, "PUT", { everyone: false, people: [maya, bot, ben] });
  expect([await seen("maya"), await seen("ben")]).toEqual(["Step one", "Step one"]);
  await ok("olga", `/skills/${name}/push`, "POST");
  expect([await seen("maya"), await seen("ben")]).toEqual(["Step two", "Step two"]);
  expect((await ok("olga", `/skills/${name}`)).pending).toBeNull();
  expect((await call("maya", `/skills/${name}`, "PUT", { description: "x", body: "mine" })).status).toBe(403);
  const copy = await ok("maya", `/skills/${name}/copy`, "POST");
  await ok("maya", `/skills/${copy.name}`, "PUT", { description: "My way", body: "Mine" });
  expect([await seen("maya"), (await ok("maya", `/skills/${copy.name}`)).body]).toEqual(["Step two", "Mine"]);
  await ok("olga", `/skills/${name}/share`, "PUT", { everyone: false, people: [ben] });
  expect([await seen("maya"), await seen("ben")]).toEqual([null, "Step two"]);
  // Everyone also means people who come later.
  await ok("olga", `/skills/${name}/share`, "PUT", { everyone: true, people: [] });
  expect(await seen("maya")).toBe("Step two");
  expect((await ok("olga", `/skills/${name}/share`)).people.length).toBeGreaterThan(2);
  await ok("olga", `/skills/${name}`, "DELETE");
  expect([await seen("maya"), await seen("ben")]).toEqual([null, null]);
});
test("a skill with the same name is named before sharing", async () => {
  await ok("ben", "/skills", "POST", { name: "Same", description: "Ben's", body: "Ben's" });
  await ok("olga", "/skills", "POST", { name: "Same", description: "Olga's", body: "Use $WINDSOR_API_KEY" });
  const choices = await ok("olga", "/skills/same/share");
  expect(choices.ownerLinks).toBe(true);
  expect(choices.people.filter((person: any) => person.hidden).map((person: any) => person.name)).toEqual(["Ben"]);
  await ok("olga", "/skills/same/share", "PUT", { everyone: true, people: [] });
  expect((await ok("ben", "/skills/same")).body).toBe("Ben's");
  expect((await ok("maya", "/skills/same")).body).toContain("Use");
});
test("people pin and rename their own chats, and nobody else's", async () => {
  const chat = await say("maya", "hello"), row = async () => (await ok("maya", "/chats")).find((item: any) => item.id === chat.id);
  expect([chat.mine, (await row()).pinned]).toEqual([true, false]);
  await ok("maya", "/pins", "PUT", { id: chat.id, on: true }); await ok("maya", "/pins", "PUT", { id: chat.id, on: true });
  await ok("maya", `/chats/${chat.id}`, "PATCH", { title: "Spring offer" });
  expect(await row()).toMatchObject({ pinned: true, title: "Spring offer" });
  expect((await call("ben", "/pins", "PUT", { id: chat.id, on: true })).status).toBe(404);
  expect((await call("ben", `/chats/${chat.id}`, "PATCH", { title: "Mine" })).status).toBe(404);
  await ok("maya", "/pins", "PUT", { id: chat.id, on: false });
  expect((await row()).pinned).toBe(false);
});
test("pinned artifacts stay pinned after a new name and go away when deleted", async () => {
  const chat = await say("maya", 'do artifact {"action":"show","title":"Leads","kind":"chart","html":"<h1>Leads</h1>"}'), [made] = (await ok("maya", `/chats/${chat.id}`)).artifacts;
  expect(made).toMatchObject({ mine: true });
  await ok("maya", "/pins", "PUT", { id: made.id, on: true });
  await ok("maya", `/artifacts/${made.id}`, "PATCH", { title: "Leads in spring" });
  expect(await ok("maya", "/pins")).toMatchObject([{ id: made.id, title: "Leads in spring", mine: true }]);
  for (const [path, method, body] of [["/pins", "PUT", { id: made.id, on: true }], [`/artifacts/${made.id}`, "PATCH", { title: "x" }]] as const) expect((await call("ben", path, method, body)).status).toBe(404);
  expect(await ok("ben", "/pins")).toEqual([]);
  await ok("maya", `/artifacts/${made.id}`, "DELETE");
  expect(await ok("maya", "/pins")).toEqual([]);
});
test("only the owner sees who may use which company app", async () => {
  expect((await call("maya", "/access")).status).toBe(403);
  await ok("olga", `/people/${ben}/access`, "PATCH", { app: meta, can_use: true, can_change: true }); await ok("olga", `/bots/${bot}/apps`, "PATCH", { app: meta, level: "auto" });
  const { apps, people, agents } = await ok("olga", "/access");
  expect(apps.map((app: any) => app.id)).toContain(meta); expect(apps.map((app: any) => app.id)).not.toContain(own);
  expect([people.find((one: any) => one.id === ben).levels[meta], agents.find((one: any) => one.id === bot).levels[meta]]).toEqual(["ask", "auto"]);
  expect(["loginEnds" in await ok("olga", "/me"), "loginEnds" in await ok("maya", "/me")]).toEqual([true, false]);
});
