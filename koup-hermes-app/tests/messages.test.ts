import { afterAll, beforeAll, expect, test } from "bun:test";
import { startKoup } from "./fake-hermes.ts";

// A message must never get lost and never start the work twice, whatever Hermes does.
let koup: Awaited<ReturnType<typeof startKoup>>, cookie = "";
const call = async (path: string, method = "GET", body?: unknown) => {
  const response = await fetch(`${koup.url}/api${path}`, { method, headers: { cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return await response.json() as any;
};
const send = async (text: string, chat?: string) => { const began = Date.now(), { id } = await call(chat ? `/chats/${chat}/messages` : "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium" }); return { id: id as string, took: Date.now() - began }; };
const until = async (id: string, what: (chat: any) => boolean, tries = 400) => { for (let i = 0; i < tries; i++) { const chat = await call(`/chats/${id}`); if (what(chat)) return chat; await Bun.sleep(150); } throw new Error("Waited too long"); };
const answered = (id: string) => until(id, (chat) => !chat.live);
const said = (chat: any) => chat.items.filter((item: any) => item.type === "user").map((item: any) => item.text);
const answers = (chat: any) => chat.items.filter((item: any) => item.type === "assistant").length;

beforeAll(async () => {
  koup = await startKoup(4740);
  const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: "maya@koup.test", password: "test-password" }) });
  cookie = response.headers.get("set-cookie")!.split(";")[0]!;
}, 60_000);
afterAll(() => koup?.stop());

test("a busy Hermes: the chat stays, opens quickly, and the work is done once", async () => {
  const old = await send("an old question"); await answered(old.id);
  koup.fake.mode.now = "busy";
  const { id, took } = await send("hello while busy");
  expect(took).toBeLessThan(1000);
  expect((await call("/chats")).find((row: any) => row.id === id).busy).toBe(true);
  const began = Date.now(), now = await call(`/chats/${id}`), before = await call(`/chats/${old.id}`);
  expect(Date.now() - began).toBeLessThan(1000);
  expect([said(now), now.live.state]).toEqual([["hello while busy"], "starting"]);
  expect([said(before), answers(before)]).toEqual([["an old question"], 1]);
  // Koup gives up on the first try after 20 seconds and asks again with the same key.
  const done = await answered(id);
  koup.fake.mode.now = "normal";
  expect([said(done), answers(done), done.last.status]).toEqual([["hello while busy"], 1, "completed"]);
  expect(koup.fake.tries.slice(1).length).toBeGreaterThan(1);
  expect(new Set(koup.fake.tries.slice(1)).size).toBe(1);
}, 90_000);

test("a full Hermes: the message waits for its turn, and can be stopped", async () => {
  koup.fake.mode.now = "full";
  const a = await send("wait for me"), b = await send("not this one");
  expect(said(await until(a.id, (chat) => chat.live?.state === "waiting"))).toEqual(["wait for me"]);
  await call(`/chats/${b.id}/stop`, "POST", {});
  const stopped = await answered(b.id);
  expect([said(stopped), stopped.last.status]).toEqual([["not this one"], "cancelled"]);
  koup.fake.mode.now = "normal";
  const done = await answered(a.id);
  expect([said(done), answers(done)]).toEqual([["wait for me"], 1]);
  expect(answers(await call(`/chats/${b.id}`))).toBe(0);
}, 30_000);

test("a restart of Koup does not lose a message that was still waiting", async () => {
  koup.fake.mode.now = "full";
  const { id } = await send("stay through a restart");
  await until(id, (chat) => chat.live?.state === "waiting");
  await koup.restart();
  expect(said(await call(`/chats/${id}`))).toEqual(["stay through a restart"]);
  koup.fake.mode.now = "normal";
  const done = await answered(id);
  expect([said(done), answers(done)]).toEqual([["stay through a restart"], 1]);
}, 30_000);

test("when Hermes refuses, the chat says so and the message can be sent again", async () => {
  koup.fake.mode.now = "broken";
  const { id } = await send("try this"), refused = await answered(id);
  expect([said(refused), refused.last]).toEqual([["try this"], { status: "failed", error: "Not allowed", unsent: true }]);
  koup.fake.mode.now = "normal";
  await call(`/chats/${id}/retry`, "POST", {});
  const done = await answered(id);
  expect([said(done), answers(done), done.last.status]).toEqual([["try this"], 1, "completed"]);
  // A failed message also stays in its place when the person just goes on.
  koup.fake.mode.now = "broken"; await send("lost?", id); await answered(id);
  koup.fake.mode.now = "normal"; await send("next", id);
  expect(said(await answered(id))).toEqual(["try this", "lost?", "next"]);
}, 30_000);

test("three chats of a person work at the same time, the fourth waits its turn, also through a restart", async () => {
  const list: string[] = []; for (const n of [1, 2, 3, 4, 5]) list.push((await send(`wait ${4000 + n}`)).id);
  const states = async () => Promise.all(list.map(async (id) => { const { live } = await call(`/chats/${id}`); return live ? live.state ?? "working" : "done"; }));
  for (let i = 0; i < 40 && (await states()).filter((state) => state === "working").length < 3; i++) await Bun.sleep(50);
  expect(await states()).toEqual(["working", "working", "working", "queued", "queued"]);
  // One that waits can be stopped, and it never reaches Hermes.
  const tries = koup.fake.tries.length;
  await call(`/chats/${list[4]}/stop`, "POST", {});
  expect((await answered(list[4]!)).last.status).toBe("cancelled");
  expect(koup.fake.tries.length).toBe(tries);
  await koup.restart();
  expect((await states()).slice(0, 4)).toEqual(["working", "working", "working", "queued"]);
  const done = await answered(list[3]!);
  expect([said(done), answers(done), done.last.status]).toEqual([["wait 4004"], 1, "completed"]);
}, 40_000);

test("another person does not wait for my chats", async () => {
  const mine = cookie, list: string[] = []; for (let i = 0; i < 3; i++) list.push((await send(`wait 300${i}`)).id);
  const response = await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: "ben@koup.test", password: "test-password" }) });
  cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  const began = Date.now(), { id } = await send("hello"); await answered(id);
  expect(Date.now() - began).toBeLessThan(2500);
  cookie = mine; for (const one of list) await answered(one);
}, 30_000);

test("an artifact can be changed in parts, and an open page gets only the new numbers", async () => {
  const tool = async (args: object, chat?: string) => { const { id } = await send(`do artifact ${JSON.stringify(args)}`, chat); await answered(id); return id; };
  const chat = await tool({ action: "show", title: "Ads", html: "<h1>Ads</h1><div id=list></div>", css: "h1{color:red}", data: { ads: [{ name: "A", spend: 1 }, { name: "B", spend: 2 }] }, js: "koup.onData(() => {})" });
  const [made] = await call("/artifacts"), page = (version: number, headers = {}) => fetch(`${koup.url}/api/artifacts/${made.id}/${version}`, { headers: { cookie, ...headers } });
  await tool({ action: "edit", id: made.id, rows: [{ in: "ads", where: { name: "B" }, set: { spend: 9 } }] }, chat);
  expect(await call(`/artifacts/${made.id}/2/data?from=1`)).toEqual({ same: true, data: { ads: [{ name: "A", spend: 1 }, { name: "B", spend: 9 }] } });
  await tool({ action: "edit", id: made.id, css: "h1{color:blue}" }, chat);
  expect(await call(`/artifacts/${made.id}/3/data?from=2`)).toEqual({ same: false });
  const now = await page(3), html = await now.text();
  expect([html.includes("color:blue"), html.includes("color:red"), html.includes('"spend":9')]).toEqual([true, false, true]);
  // The same version is not sent twice, but a changed entry counts as another page.
  const tag = now.headers.get("etag")!;
  expect([(await page(3, { "If-None-Match": tag })).status, now.headers.get("content-security-policy")!.includes("allow-popups-to-escape-sandbox")]).toEqual([304, true]);
  await call(`/artifacts/${made.id}/saved`, "PUT", { set: { budget: "5" }, was: {}, drop: [] });
  expect((await page(3, { "If-None-Match": tag })).status).toBe(200);
}, 30_000);
