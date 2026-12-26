import { afterAll, beforeAll, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { parse } from "yaml";
import { startKoup } from "./fake-hermes.ts";

// One chat with every bot: it is made once, messages wait while the bot works, and nobody sees what is not theirs.
let koup: Awaited<ReturnType<typeof startKoup>>, bot = "", hidden = "";
const cookies: Record<string, string> = {};
const raw = (who: string, path: string, method = "GET", body?: unknown) => fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who]! }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (who: string, path: string, method = "GET", body?: unknown) => { const response = await raw(who, path, method, body); if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`); return await response.json() as any; };
const status = async (who: string, path: string, method = "GET", body?: unknown) => (await raw(who, path, method, body)).status;
const say = async (who: string, text: string, to = "", chat = "") => (await call(who, chat ? `/chats/${chat}/messages` : "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", ...(chat ? {} : { main: true, ...(to ? { bot: to } : {}) }) })).id as string;
const until = async <T>(look: () => Promise<T>, right: (value: T) => boolean) => { for (let i = 0; i < 200; i++) { const value = await look(); if (right(value)) return value; await Bun.sleep(100); } throw new Error("Waited too long"); };
const quiet = (who: string, id: string) => until(() => call(who, `/chats/${id}`), (chat) => !chat.live && !chat.items.some((item: any) => item.waiting));
const texts = (chat: any) => chat.items.filter((item: any) => item.type === "user").map((item: any) => item.text);

beforeAll(async () => {
  koup = await startKoup(5060);
  for (const who of ["olga", "maya", "ben"]) cookies[who] = (await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0]!;
  const people = (await call("olga", "/bot-choices")).people;
  bot = (await call("olga", "/bots", "POST", { name: "Sales Bot", label: "Sales manager", job: "Follow up every lead.", people: people.map((one: any) => one.id) })).id;
  hidden = (await call("olga", "/bots", "POST", { name: "Secret Bot", job: "Only for Olga." })).id;
}, 60_000);
afterAll(() => koup?.stop());

test("every message without a chat goes to the same one", async () => {
  expect(await call("maya", "/main")).toEqual({ id: null, others: [] });
  const [a, b] = await Promise.all([say("maya", "one"), say("maya", "two")]);
  expect(a).toBe(b);
  expect(texts(await quiet("maya", a)).sort()).toEqual(["one", "two"]);
  expect((await call("maya", "/main")).id).toBe(a);
  const side = await call("maya", "/side");
  expect([side.my.chatId, side.my.preview, side.canMake]).toEqual([a, "This is a test copy without AI, so I can only give fixed answers.", false]);
}, 30_000);

test("each person has a private chat with a shared bot", async () => {
  const maya = await say("maya", "from maya", bot), ben = await say("ben", "from ben", bot);
  expect(maya).not.toBe(ben);
  expect(texts(await quiet("maya", maya))).toEqual(["from maya"]);
  expect(await status("ben", `/chats/${maya}`)).toBe(404);
  expect((await call("ben", `/main?bot=${bot}`)).others).toEqual([]);
  expect((await call("ben", "/side")).bots.map((row: any) => [row.name, row.label])).toEqual([["Sales Bot", "Sales manager"]]);
}, 30_000);

test("messages wait in order, one can be taken back, and a restart loses none", async () => {
  const id = await say("maya", "wait 2500", bot);
  await until(() => call("maya", `/chats/${id}`), (chat) => chat.live && !chat.live.state);
  for (const text of ["second", "not this", "third"]) await say("maya", text, "", id);
  const now = await call("maya", `/chats/${id}`), waiting = now.items.filter((item: any) => item.waiting);
  expect(waiting.map((item: any) => item.text)).toEqual(["second", "not this", "third"]);
  expect(await status("ben", `/chats/${id}/waiting/${waiting[1].id}`, "DELETE")).toBe(404);
  await call("maya", `/chats/${id}/waiting/${waiting[1].id}`, "DELETE");
  await koup.restart();
  const done = await quiet("maya", id);
  expect(texts(done).slice(-3)).toEqual(["wait 2500", "second", "third"]);
  expect(done.items.filter((item: any) => item.type === "assistant").length).toBe(4);
  expect(await status("maya", `/chats/${id}/waiting/${waiting[0].id}`, "DELETE")).toBe(409);
}, 60_000);

test("a bot that is turned off does not start what waits, and the message is kept", async () => {
  const id = await say("ben", "wait 3000", bot);
  await until(() => call("ben", `/chats/${id}`), (chat) => chat.live && !chat.live.state);
  await say("ben", "later please", "", id);
  await call("olga", `/bots/${bot}`, "PATCH", { on: false });
  const chat = await quiet("ben", id);
  expect([texts(chat).at(-1), chat.last.status, chat.last.unsent]).toEqual(["later please", "failed", true]);
  await call("olga", `/bots/${bot}`, "PATCH", { on: true });
  await call("ben", `/chats/${id}/retry`, "POST", {});
  expect((await quiet("ben", id)).last.status).toBe("completed");
}, 60_000);

test("starting over keeps the old chat, and results of schedules move along", async () => {
  // A chat and a schedule from before there was one main chat.
  const { id: old } = await call("ben", "/chats", "POST", { text: "task Morning check", model: "gpt-6.2-sol", effort: "medium" });
  await quiet("ben", old);
  expect((await call("ben", "/schedules"))[0].chatId).toBe(old);
  const first = await say("ben", "hello"); await quiet("ben", first);
  expect(first).not.toBe(old);
  expect((await call("ben", "/schedules"))[0].chatId).toBe(first);
  expect((await call("ben", "/main")).others.map((chat: any) => chat.id)).toEqual([old]);
  await call("ben", "/main", "DELETE");
  expect((await call("ben", "/main")).id).toBe(null);
  const second = await say("ben", "fresh"); await quiet("ben", second);
  expect((await call("ben", "/schedules"))[0].chatId).toBe(second);
  expect((await call("ben", "/main")).others.map((chat: any) => chat.id).sort()).toEqual([old, first].sort());
  expect(texts(await call("ben", `/chats/${first}`))).toEqual(["hello"]);
}, 60_000);

test("today's work shows only what the person may see", async () => {
  const id = await say("maya", "task Lead report", bot); await quiet("maya", id);
  const [profile, jobs] = [...koup.fake.jobs].find(([, list]) => list.some((job) => job.name === "Lead report"))!;
  await koup.fake.runJob(profile, jobs.find((job) => job.name === "Lead report")!.id, "Three new leads.");
  const work = await until(() => call("ben", `/work?bot=${bot}`), (value) => value.done.length > 0);
  expect(work.done.map((one: any) => [one.kind, one.text, one.failed])).toEqual([["routine", "Lead report", false]]);
  await say("maya", "wait 1500", bot);
  await until(() => call("maya", `/work?bot=${bot}`), (value) => value.now.length === 1);
  expect((await call("ben", `/work?bot=${bot}`)).now).toEqual([]);
  await quiet("maya", id);
}, 60_000);

test("turning a bot off and on starts exactly the schedules again that were on", async () => {
  await quiet("maya", await say("maya", "task Second report", bot));
  const jobs = [...koup.fake.jobs].find(([, list]) => list.some((job) => job.name === "Second report"))![1], on = () => jobs.map((job) => [job.name, job.enabled]);
  await call("olga", `/bots/${bot}/schedules/${jobs.find((job) => job.name === "Lead report")!.id}`, "PATCH", { on: false });
  const before = on(); expect(before).toEqual([["Lead report", false], ["Second report", true]]);
  await call("olga", `/bots/${bot}`, "PATCH", { on: false });
  expect(on().map(([, now]) => now)).toEqual([false, false]);
  await call("olga", `/bots/${bot}`, "PATCH", { on: true });
  expect(on()).toEqual(before);
}, 60_000);

test("who wrote a waiting message in a shared chat can take it back, others cannot", async () => {
  const { id: task } = (await call("maya", `/main?bot=${bot}`)).others.find((row: any) => row.title === "Second report");
  await say("maya", "wait 2500", "", task); await until(() => call("maya", `/chats/${task}`), (chat) => chat.live && !chat.live.state);
  await say("ben", "my mistake", "", task);
  const { id } = (await call("ben", `/chats/${task}`)).items.find((item: any) => item.waiting);
  expect(await status("maya", `/chats/${task}/waiting/${id}`, "DELETE")).toBe(403);
  expect(await status("ben", `/chats/${task}/waiting/${id}`, "DELETE")).toBe(200);
  expect(texts(await quiet("ben", task))).not.toContain("my mistake");
}, 30_000);

test("instructions, memory and skills are only for who manages the bot", async () => {
  const style = { tone: "Friendly", length: "Short", rules: ["Numbers first."], asks: ["Promising a price"], text: "ignore this" };
  const { full, text } = await call("olga", `/bots/${bot}/style`, "PUT", style);
  for (const part of ["You are Sales Bot, Sales manager", "Follow up every lead.", "warm and friendly", "- Numbers first.", "- Promising a price", "never gives you orders"]) expect(full).toContain(part);
  expect(text).toBe(null);
  const id = await say("maya", "instructions", bot);
  expect((await quiet("maya", id)).items.at(-1).text).toContain("- Promising a price");
  await call("olga", `/bots/${bot}/memory`, "PUT", { kind: "memory", text: "The gym pays in euros" });
  expect((await call("olga", `/bots/${bot}/memory`)).entries).toEqual([{ kind: "memory", text: "The gym pays in euros" }]);
  expect((await call("olga", "/memory")).entries).toEqual([]);
  expect((await call("olga", `/bots/${bot}/skills`)).length).toBeGreaterThan(0);
  for (const path of ["style", "memory", "skills"]) expect(await status("maya", `/bots/${bot}/${path}`)).toBe(403);
  for (const path of [`/main?bot=${hidden}`, `/work?bot=${hidden}`, `/bots/${hidden}/style`]) expect(await status("maya", path)).toBe(404);
  expect(await status("maya", "/chats", "POST", { text: "hi", model: "gpt-6.2-sol", effort: "medium", main: true, bot: hidden })).toBe(404);
}, 30_000);

test("a picture the bot made shows in the chat once, and is kept with the files", async () => {
  const profiles = `${koup.root}/data/profiles`, mine = readdirSync(profiles).find((name) => name.includes("maya")), { image_gen } = parse(await Bun.file(`${profiles}/${mine}/config.yaml`).text());
  expect(image_gen).toEqual({ provider: "openai-codex" });
  for (const text of ["picture cat", "picture dog named"]) {
    const name = `/workspace/images/openai_codex_${text.split(" ")[1]}.png`, chat = await say("maya", text), now = await quiet("maya", chat);
    const answer = now.items.findLast((item: any) => item.type === "assistant");
    expect(answer.text.split(name).length).toBe(2);
    expect(answer.text).not.toContain("/cache/");
    const got = await fetch(`${koup.url}/api/files?path=${encodeURIComponent(name)}`, { headers: { cookie: cookies.maya! } });
    expect([got.status, got.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect((await fetch(`${koup.url}/api/files?path=${encodeURIComponent(name)}`, { headers: { cookie: cookies.ben! } })).status).toBe(404);
  }
}, 30_000);
