import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { startKoup } from "./fake-hermes.ts";

// Messages between bots and people, and that a card comes in the chat that asked for it.
let koup: Awaited<ReturnType<typeof startKoup>>, ads = "", sales = "", secret = "";
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
const raw = (who: string, path: string, method = "GET", body?: unknown) => fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who]! }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (who: string, path: string, method = "GET", body?: unknown) => { const response = await raw(who, path, method, body); if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`); return await response.json() as any; };
const until = async <T>(look: () => Promise<T>, right: (value: T) => unknown, seconds = 20) => { let value: T; for (let i = 0; i < seconds * 10; i++) { value = await look(); if (right(value)) return value; await Bun.sleep(100); } throw new Error(`Waited too long: ${JSON.stringify(value!)}`); };
const chatOf = (who: string, id: string) => call(who, `/chats/${id}`);
const quiet = (who: string, id: string) => until(() => chatOf(who, id), (chat) => !chat.live && !chat.items.some((item: any) => item.waiting));
/** Into the one chat with a bot, or into a new chat. */
const send = async (who: string, text: string, bot = "", main = true) => (await call(who, "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", main, ...(bot ? { bot } : {}) })).id as string;
const say = async (who: string, text: string, bot = "") => quiet(who, await send(who, text, bot));
const last = (chat: any) => chat.items.findLast((item: any) => item.type === "assistant").text as string;
const messages = (args: object) => `do messages ${JSON.stringify(args)}`;
const note = (chat: any, kind: string) => chat.items.findLast((item: any) => item.kind === kind);
const others = (who: string, bot: string) => call(who, `/main?bot=${bot}`).then((main) => main.others as any[]);
const list = async (who: string, bot = "") => JSON.parse(last(await say(who, messages({ action: "list" }), bot)));

beforeAll(async () => {
  koup = await startKoup(5140);
  for (const who of ["olga", "maya", "ben"]) { cookies[who] = (await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0]!; ids[who] = (await call(who, "/me")).id; }
  ads = (await call("olga", "/bots", "POST", { name: "Ads Bot", job: "Look after the ads.", people: [ids.maya, ids.ben] })).id;
  sales = (await call("olga", "/bots", "POST", { name: "Sales Bot", job: "Follow up leads.", people: [ids.maya] })).id;
  secret = (await call("olga", "/bots", "POST", { name: "Secret Bot", job: "Only for Olga." })).id;
}, 60_000);
afterAll(() => koup?.stop());

test("everyone can only write to the bots and people they have", async () => {
  const [maya, ben, viaAds] = [await list("maya"), await list("ben"), await list("ben", ads)];
  expect([maya.bots.map((bot: any) => bot.name), maya.people]).toEqual([["Ads Bot", "Sales Bot"], ["Ben", "Olga"]]);
  expect(ben.bots.map((bot: any) => bot.name)).toEqual(["Ads Bot"]);
  // Ads Bot works for Ben here, so it cannot reach more than Ben can.
  expect([viaAds.bots, viaAds.people]).toEqual([[], ["Maya", "Olga"]]);
  expect(last(await say("ben", messages({ action: "send", to: "Sales Bot", message: "hi" }), ads))).toContain("There is no single bot or person");
  expect(last(await say("maya", messages({ action: "send", to: "Secret Bot", message: "hi" })))).toContain("There is no single bot or person");
  // Ben cannot use Sales Bot, so Sales Bot cannot write to Ben either.
  expect((await list("maya", sales)).people).toEqual(["Olga"]);
}, 60_000);

test("people and bots cannot get the same name", async () => {
  expect([(await raw("olga", "/bots", "POST", { name: "maya", job: "Help." })).status, (await raw("olga", "/bots", "POST", { name: "ads bot", job: "Help." })).status, (await raw("olga", "/people", "POST", { name: "Sales Bot", email: "sales.koup@gmail.com", password: "test-password" })).status]).toEqual([400, 400, 400]);
}, 30_000);

test("a bot asks another bot and gets the answer at once", async () => {
  const chat = await say("maya", messages({ action: "send", to: "Sales Bot", message: "input" }));
  expect(last(chat)).toContain("Sales Bot answered:");
  expect(last(chat)).toContain("Message from the bot Maya's bot.");
  expect(last(chat)).not.toContain("manages you");
  expect(note(chat, "talk").data).toMatchObject({ from: "My bot", to: "Sales Bot", status: "answered", text: "input" });
  // The line stands above the answer, and Maya can read the other side. It is not marked as new, and nobody else sees it.
  expect(chat.items.at(-1).type).toBe("assistant");
  const talk = { id: note(chat, "talk").data.chat };
  expect(await others("maya", sales)).toEqual([]);
  // The chat of Maya with Sales Bot shows it too, and the bot knows of it the next time.
  const heard = note(await chatOf("maya", (await call("maya", "/side")).bots.find((bot: any) => bot.id === sales).chatId), "talk").data;
  expect(heard).toMatchObject({ heard: true, from: "My bot", to: "Sales Bot", text: "input", status: "answered", chat: talk.id });
  expect(heard.reply).toContain("Message from the bot Maya's bot.");
  const told = last(await say("maya", "input", sales));
  expect(told).toContain("Meanwhile, in another chat, Maya's bot asked you for this person"); expect(last(await say("maya", "input", sales))).not.toContain("Meanwhile");
  // What comes later stands below the answers that were there before.
  await say("maya", messages({ action: "send", to: "Sales Bot", message: "later" }));
  expect((await chatOf("maya", (await call("maya", "/side")).bots.find((bot: any) => bot.id === sales).chatId)).items.at(-1)).toMatchObject({ kind: "talk", data: { heard: true, text: "later" } });
  expect((await chatOf("maya", talk.id)).items[0]).toMatchObject({ text: "input", talk: { kind: "ask", bot: true, name: "Maya's bot" } });
  expect([(await raw("ben", `/chats/${talk.id}`)).status, (await raw("olga", `/chats/${talk.id}`)).status]).toEqual([404, 404]);
  expect(note(await say("maya", messages({ action: "send", to: "Sales Bot", message: "again" })), "talk").data.chat).toBe(talk.id);
}, 40_000);

test("an answer that comes late, also after a restart, starts a message in the chat that asked", async () => {
  const id = await send("maya", messages({ action: "send", to: "Sales Bot", message: "wait 5000" }), ads);
  await until(async () => { const row = note(await chatOf("maya", id), "talk"); return row && await chatOf("maya", row.data.chat); }, (chat) => chat?.live);
  // Koup starts again while Sales Bot works, so nobody waits inside the call any more.
  await koup.restart();
  const chat = await until(() => chatOf("maya", id), (now) => !now.live && now.items.some((item: any) => item.talk?.kind === "answer") && now.items.at(-1).type === "assistant", 30);
  expect(chat.items.filter((item: any) => item.talk?.kind === "answer").map((item: any) => item.talk)).toEqual([{ kind: "answer", bot: true, name: "Sales Bot" }]);
  expect(note(chat, "talk").data.status).toBe("answered");
}, 60_000);

test("a card of a bot that was asked shows where the person is, and after the yes the result comes there", async () => {
  const meta = (await call("olga", "/company")).find((app: any) => app.name.startsWith("Meta Ads")).id;
  for (const bot of [ads, sales]) await call("olga", `/bots/${bot}/apps`, "PATCH", { app: meta, level: "ask" });
  const change = (name: string) => `do use_app ${JSON.stringify({ app: "Meta Ads", tool: "upload_ad", arguments: { campaign_id: "p1", name, headline: "b", text: "c" } })}`, send1 = (to: string, message: string) => messages({ action: "send", to, message });
  const main = async (bot: string) => chatOf("maya", (await call("maya", "/side")).bots.find((row: any) => row.id === bot).chatId);
  // Maya's bot asks Ads Bot, and Ads Bot asks Sales Bot, who wants to change something.
  const chat = await say("maya", send1("Ads Bot", send1("Sales Bot", change("deep")))), card = note(chat, "confirm");
  expect(card.data).toMatchObject({ by: "Sales Bot", status: "waiting", args: { name: "deep" } });
  expect(note(await main(sales), "confirm").id).toBe(card.id);
  expect(note(await main(ads), "confirm")).toBeUndefined();
  const side = await call("maya", "/side");
  expect([side.my.state, side.bots.find((row: any) => row.id === sales).waiting]).toEqual(["need", (await main(sales)).id]);
  // Nobody else may say yes, also not the owner.
  for (const who of ["ben", "olga"]) expect((await raw(who, `/notes/${card.id}`, "POST", { yes: true })).status).toBe(404);
  await Promise.all([1, 2].map(() => raw("maya", `/notes/${card.id}`, "POST", { yes: true })));
  const after = await until(() => chatOf("maya", chat.id), (now) => !now.live && now.items.filter((item: any) => item.talk?.kind === "answer").length > 0 && now.items.at(-1).type === "assistant");
  expect(note(after, "confirm").data.status).toBe("done"); expect(note(await main(sales), "confirm").data.status).toBe("done");
  expect(after.items.filter((item: any) => item.talk?.kind === "answer").map((item: any) => item.talk.name)).toEqual(["Ads Bot"]);
  // The bot that made the card was told what came of it, exactly once.
  const deep = await chatOf("maya", note(await main(sales), "talk").data.chat);
  expect(deep.items.filter((item: any) => item.type === "user" && item.text === "The person answered your card.").length).toBe(1);
  expect((await call("maya", "/side")).my.state).toBe("idle");
  // With a no nothing is done, and the bots hear that as well.
  const second = await say("maya", send1("Sales Bot", change("never"))); await call("maya", `/notes/${note(second, "confirm").id}`, "POST", { yes: false });
  expect(note(await until(() => chatOf("maya", chat.id), (now) => !now.live && now.items.filter((item: any) => item.talk?.kind === "answer").length > 1), "confirm").data.status).toBe("declined");
}, 90_000);

test("two bots cannot ask each other in a circle", async () => {
  const back = messages({ action: "send", to: "Ads Bot", message: "and you?" });
  expect(last(await say("maya", messages({ action: "send", to: "Sales Bot", message: back }), ads))).toContain("Ads Bot is waiting for your answer here");
}, 30_000);

test("a bot writes to a person, and the answer goes back", async () => {
  const asked = await say("ben", messages({ action: "send", to: "Maya", message: "Please call the new lead." }), ads);
  expect(last(asked)).toContain("Maya sees the message");
  expect(note(asked, "talk").data).toMatchObject({ to: "Maya", status: "sent" });
  const row = (await call("maya", "/side")).bots.find((bot: any) => bot.id === ads);
  expect([row.unread, row.preview]).toEqual([true, "Please call the new lead."]);
  const seen = note(await chatOf("maya", row.chatId), "message");
  expect(seen.data).toMatchObject({ from: "Ads Bot", asked: "Ben", text: "Please call the new lead.", status: "sent" });
  const input = last(await say("maya", "input", ads)), id = input.match(/action answer, id ([0-9a-f-]{36})/)![1]!;
  // Someone else, or the same person at another bot, cannot answer in Maya's name.
  for (const [who, bot] of [["ben", ads], ["maya", sales], ["maya", ""], ["olga", ads]] as const) expect(last(await say(who, messages({ action: "answer", id, message: "fake" }), bot))).toContain("There is no message with this id");
  expect(last(await say("maya", messages({ action: "answer", id, message: "I called, they come on Friday." }), ads))).toBe("Passed on.");
  const back = await until(() => chatOf("ben", asked.id), (now) => !now.live && now.items.some((item: any) => item.talk?.kind === "answer") && now.items.at(-1).type === "assistant");
  expect(back.items.find((item: any) => item.talk?.kind === "answer")).toMatchObject({ text: "I called, they come on Friday.", talk: { bot: false, name: "Maya" } });
  expect(note(await chatOf("maya", row.chatId), "message").data.status).toBe("answered");
}, 60_000);

test("someone's own bot writes to a colleague, who sees it at their own bot", async () => {
  await say("olga", messages({ action: "send", to: "Ben", message: "Meeting moved to 3.", needs_answer: false }));
  const { my } = await call("ben", "/side"), chat = await chatOf("ben", my.chatId);
  expect([my.unread, note(chat, "message").data]).toMatchObject([true, { from: "Olga", text: "Meeting moved to 3.", wants: false }]);
  expect(last(await say("ben", "input"))).toContain("It does not need an answer.");
}, 30_000);

test("a scheduled run writes to a person, and the answer comes into the chat of the schedule", async () => {
  for (const name of ["Lead check", "Other work"]) await say("olga", `task ${name}`, sales);
  const [profile, jobs] = [...koup.fake.jobs].find(([, list]) => list.some((job) => job.name === "Lead check"))!, job = jobs.find((item) => item.name === "Lead check")!;
  const task = (await until(() => others("olga", sales), (rows) => rows.some((row) => row.title.startsWith("Lead check")))).find((row) => row.title.startsWith("Lead check"));
  expect(await koup.fake.jobCalls(profile, job.id, "messages", { action: "send", to: "Maya", message: "Did the lead call back?" })).toContain("Maya sees the message");
  const id = last(await say("maya", "input", sales)).match(/action answer, id ([0-9a-f-]{36})/)![1]!;
  await say("maya", messages({ action: "answer", id, message: "Yes, they did." }), sales);
  const chat = await until(() => chatOf("olga", task.id), (now) => !now.live && now.items.some((item: any) => item.talk?.kind === "answer") && now.items.at(-1).type === "assistant");
  expect(chat.items.find((item: any) => item.talk?.kind === "answer")).toMatchObject({ text: "Yes, they did.", talk: { bot: false, name: "Maya" } });
}, 40_000);

test("nobody sees messages of others in the list", async () => {
  expect((await list("maya", ads)).messages.map((row: any) => row.message)).toContain("Please call the new lead.");
  expect((await list("olga", ads)).messages).toEqual([]);
}, 30_000);

test("someone's own bot in two chats: each card comes in the chat that asked", async () => {
  const change = (name: string) => `do use_app ${JSON.stringify({ app: "Meta Ads", tool: "upload_ad", arguments: { campaign_id: "p1", name, headline: "b", text: "c" } })}`;
  const [a, b] = await Promise.all([send("maya", change("first"), "", false), send("maya", change("second"), "", false)]);
  for (const [id, name] of [[a, "first"], [b, "second"]] as const) { const chat = await quiet("maya", id!), cards = chat.items.filter((item: any) => item.kind === "confirm"); expect(cards.map((item: any) => item.data.args.name)).toEqual([name]); }
}, 30_000);

test("files go along with a message and with the answer", async () => {
  const upload = async (who: string, name: string, bot = "") => { const form = new FormData(); form.append("file", new File([`from ${who}`], name)); if (bot) form.append("person", bot); const response = await fetch(`${koup.url}/api/files${bot ? `?person=${bot}` : ""}`, { method: "POST", headers: { cookie: cookies[who]! }, body: form }); return (await response.json() as any).path as string; };
  const file = async (who: string, path: string, bot = "") => { const response = await raw(who, `/files?path=${encodeURIComponent(path)}${bot ? `&person=${bot}` : ""}`); return response.status === 200 ? response.text() : response.status; };
  const mine = await upload("maya", "leads.csv");
  // The other bot gets its own copy, and its answer names a file that comes back as a copy too.
  const chat = await say("maya", messages({ action: "send", to: "Sales Bot", message: "input", files: [mine] })), talk = note(chat, "talk").data;
  const other = await chatOf("maya", talk.chat), copy = other.items.findLast((item: any) => item.type === "user").files[0];
  expect(copy).not.toBe(mine);
  expect([await file("maya", copy, sales), talk.files, talk.replyFiles.length]).toEqual(["from maya", [mine], 1]);
  expect(await file("maya", talk.replyFiles[0])).toBe("from maya");
  expect(last(chat)).toContain(talk.replyFiles[0]);
  // A person sees it in their own chat.
  await say("maya", messages({ action: "send", to: "Olga", message: `Look at ${mine}`, needs_answer: false }));
  const [{ my }] = [await call("olga", "/side")], shown = note(await chatOf("olga", my.chatId), "message").data;
  expect([await file("olga", shown.files[0]), shown.text]).toEqual(["from maya", `Look at ${shown.files[0]}`]);
  expect(last(await say("maya", messages({ action: "send", to: "Olga", message: "x", files: ["/workspace/none.txt"] })))).toContain("There is no file at");
}, 60_000);

test("the list of apps says what each one is for, and the old name of the database still works", async () => {
  const db = new Database(`${koup.root}/koup/koup.db`); db.exec("PRAGMA busy_timeout = 5000");
  for (const [id, name, url] of [["t-data", "Koup Data", "koup://data"], ["t-mcp", "Koup MCP", "https://automarkt.getkoup.com/api/mcp"]] as const) { db.query("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, ?, ?, 0, NULL, 'connected', 1)").run(id, name, url); db.query("INSERT INTO mcp_access VALUES (?, ?, 1, 0)").run(id, ids.maya!); }
  db.close(); await koup.restart();
  const { apps } = JSON.parse(last(await say("maya", "do apps {}"))), about = (name: string) => apps.find((app: any) => app.app === name)?.about ?? "";
  expect([about("Koup Database").includes("SQL"), about("Koup MCP").includes("Ads Task Manager"), about("Koup Data")]).toEqual([true, true, ""]);
  expect(last(await say("maya", `do apps ${JSON.stringify({ app: "Koup Data" })}`))).toContain('"app":"Koup Database"');
}, 40_000);

test("deleting a person takes their messages along", async () => {
  await call("olga", `/people/${ids.ben}`, "DELETE", { name: "Ben" });
  const db = new Database(`${koup.root}/koup/koup.db`, { readonly: true });
  expect(db.query("SELECT COUNT(*) AS n FROM bot_messages WHERE ?1 IN (from_id, to_id, person_id)").get(ids.ben!)).toEqual({ n: 0 });
  db.close();
}, 40_000);
