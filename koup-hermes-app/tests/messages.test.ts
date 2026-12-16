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
