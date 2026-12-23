import { afterAll, beforeAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { startKoup } from "./fake-hermes.ts";

// Bots that look after themselves: check-ins without a message, and repairing what did not work.
let koup: Awaited<ReturnType<typeof startKoup>>, ads = "", profile = "", chatGpt: Bun.Server<undefined> | undefined, full = true;
const cookies: Record<string, string> = {}, ids: Record<string, string> = {};
const raw = (who: string, path: string, method = "GET", body?: unknown) => fetch(`${koup.url}/api${path}`, { method, headers: { cookie: cookies[who]! }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const call = async (who: string, path: string, method = "GET", body?: unknown) => { const response = await raw(who, path, method, body); if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`); return await response.json() as any; };
const until = async <T>(look: () => Promise<T>, right: (value: T) => unknown, seconds = 20) => { let value: T; for (let i = 0; i < seconds * 10; i++) { value = await look(); if (right(value)) return value; await Bun.sleep(100); } throw new Error(`Waited too long: ${JSON.stringify(value!)}`); };
const chatOf = (who: string, id: string) => call(who, `/chats/${id}`);
const say = async (who: string, text: string, bot = "") => { const { id } = await call(who, "/chats", "POST", { text, model: "gpt-6.2-sol", effort: "medium", main: true, ...(bot ? { bot } : {}) }); return until(() => chatOf(who, id), (chat) => !chat.live && !chat.items.some((item: any) => item.waiting)); };
const main = async (who: string, bot = "") => { const { id } = await call(who, `/main${bot ? `?bot=${bot}` : ""}`); return id ? chatOf(who, id) : { items: [] }; };
const others = (who: string, bot = "") => call(who, `/main${bot ? `?bot=${bot}` : ""}`).then((data) => data.others as any[]);
const care = (who: string, bot = "") => call(who, `/work${bot ? `?bot=${bot}` : ""}`).then((data) => data.care);
const db = <T>(sql: string, ...values: any[]) => { const file = new Database(`${koup.root}/koup/koup.db`); try { file.exec("PRAGMA busy_timeout = 3000"); return file.query(sql).all(...values) as T[]; } finally { file.close(); } };
const fixes = (chat: any) => chat.items.filter((item: any) => item.talk?.kind === "fix");

beforeAll(async () => {
  process.env.KOUP_CARE_MS = "1000";
  chatGpt = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ rate_limit: { primary_window: { used_percent: full ? 100 : 5, limit_window_seconds: 18_000, reset_at: 1 } } }) });
  process.env.KOUP_CHATGPT_URL = `http://127.0.0.1:${chatGpt.port}/`;
  koup = await startKoup(5180);
  for (const who of ["olga", "maya"]) { cookies[who] = (await fetch(`${koup.url}/api/login`, { method: "POST", body: JSON.stringify({ email: `${who}@koup.test`, password: "test-password" }) })).headers.get("set-cookie")!.split(";")[0]!; ids[who] = (await call(who, "/me")).id; }
  ads = (await call("olga", "/bots", "POST", { name: "Ads Bot", job: "Look after the ads.", people: [ids.maya] })).id;
  profile = db<{ profile: string }>("SELECT profile FROM users WHERE id = ?", ads)[0]!.profile;
}, 60_000);
afterAll(() => { delete process.env.KOUP_CARE_MS; delete process.env.KOUP_CHATGPT_URL; koup?.stop(); void chatGpt?.stop(true); });

test("a check-in with nothing to say stays invisible", async () => {
  expect((await care("olga", ads)).every).toBe(60);
  expect((await care("maya")).every).toBe(0);
  // Only who manages the bot decides about it.
  expect([(await raw("maya", `/care?bot=${ads}`, "PUT", { every: 30 })).status, (await raw("olga", `/care?bot=${ads}`, "PUT", { every: 7 })).status]).toEqual([403, 400]);
  await call("olga", `/care?bot=${ads}`, "PUT", { every: 30 });
  db("UPDATE care SET next_at = 1 WHERE user_id = ?", ads);
  const now = await until(() => care("olga", ads), (value) => value.result === "quiet" && value.next > Date.now());
  expect(now.next - Date.now()).toBeLessThan(31 * 60_000);
  expect(koup.fake.mode.wakes.at(-1)).toContain("look after your job");
  const [chat] = await others("maya", ads);
  expect([chat.title, chat.unread, (await chatOf("maya", chat.id)).items]).toEqual(["Check-ins", false, []]);
}, 40_000);

test("a check-in that still waits is not followed by a second one right away", async () => {
  const before = koup.fake.mode.wakes.length, due = () => db("UPDATE care SET next_at = 1 WHERE user_id = ?", ads);
  koup.fake.mode.now = "full"; due();
  await until(() => care("olga", ads), (value) => value.next > Date.now());
  due(); await until(() => care("olga", ads), (value) => value.next > Date.now());
  koup.fake.mode.now = "normal";
  await until(async () => koup.fake.mode.wakes.length, (count) => count > before);
  await Bun.sleep(7000);
  expect(koup.fake.mode.wakes.length).toBe(before + 1);
}, 60_000);

test("news of a check-in is shown, for someone's own bot in the one chat", async () => {
  koup.fake.mode.wake = "The spend of today is twice the budget.";
  await call("olga", `/care?bot=${ads}`, "POST");
  const chat = await until(async () => (await others("maya", ads))[0], (row) => row.unread);
  expect((await chatOf("maya", chat.id)).items.map((item: any) => item.talk?.kind ?? item.text)).toEqual(["wake", koup.fake.mode.wake]);
  await say("maya", "hello");
  await call("maya", "/care", "POST");
  const own = await until(() => main("maya"), (now) => now.items.some((item: any) => item.kind === "schedule"));
  expect(own.items.at(-1).data).toMatchObject({ name: "Check-in", text: koup.fake.mode.wake });
  expect((await say("maya", "input")).items.at(-1).text).toContain("You checked in by yourself and posted this");
  koup.fake.mode.wake = "[SILENT]";
}, 40_000);

test("a bot repairs a schedule that failed, and a person hears only when it fails again", async () => {
  await say("olga", "task Daily report", ads);
  const job = koup.fake.jobs.get(profile)![0]!, task = (await until(() => others("olga", ads), (rows) => rows.some((row) => row.title === "Daily report"))).find((row) => row.title === "Daily report");
  await koup.fake.runJob(profile, job.id, "The sheet was not found", true);
  const chat = await until(() => chatOf("olga", task.id), (now) => fixes(now).length === 1 && now.items.at(-1).type === "assistant");
  expect(fixes(chat)[0].text).toContain("The sheet was not found");
  expect((await care("olga", ads)).problems).toHaveLength(1);
  // People who only use the bot do not see what is wrong inside it.
  expect((await care("maya", ads)).problems).toEqual([]);
  await koup.fake.runJob(profile, job.id, "The sheet was not found", true);
  const told = await until(() => main("olga", ads), (now) => now.items.some((item: any) => item.kind === "care"));
  expect(told.items.at(-1).data.text).toContain("failed again");
  await koup.fake.runJob(profile, job.id, "All fine");
  await until(() => care("olga", ads), (now) => !now.problems.length);
  expect(fixes(await chatOf("olga", task.id))).toHaveLength(1);
}, 60_000);

test("the limit of ChatGPT is told one time and never tried again by itself", async () => {
  const job = koup.fake.jobs.get(profile)![0]!, before = (await main("olga")).items.length;
  await koup.fake.runJob(profile, job.id, "Error 429: usage limit reached", true);
  const own = await until(() => main("olga"), (now) => now.items.length > before);
  expect(own.items.at(-1).data.text).toContain("usage limit reached");
  const chat = await say("maya", "break usage limit reached", ads);
  await Bun.sleep(1500);
  expect([fixes(await chatOf("maya", chat.id)).length, (await main("olga")).items.length]).toEqual([0, own.items.length]);
  await say("maya", "hello", ads); await say("olga", "hello", ads);
  expect((await care("olga", ads)).problems).toEqual([]);
}, 40_000);

test("an answer that broke off is finished once", async () => {
  const { id } = await say("maya", "break");
  const chat = await until(() => chatOf("maya", id), (now) => fixes(now).length && !now.live && now.items.at(-1).type === "assistant");
  expect(fixes(chat)[0].text).toContain("The connection broke");
  await Bun.sleep(1000);
  expect(fixes(await chatOf("maya", id))).toHaveLength(1);
}, 40_000);

test("an app that lost its connection is told once", async () => {
  db("INSERT INTO mcps (id, name, url, status, created_at) VALUES ('lost', 'Lost App', 'http://127.0.0.1:1/', 'connected', 1)");
  await Bun.sleep(1500);
  db("UPDATE mcps SET status = 'sign_in' WHERE id = 'lost'");
  const chat = await until(() => main("olga"), (now) => now.items.at(-1).data?.text?.includes("Lost App"));
  await Bun.sleep(2200);
  expect((await main("olga")).items.length).toBe(chat.items.length);
  db("UPDATE mcps SET status = 'connected' WHERE id = 'lost'");
  await until(() => care("olga"), (now) => !now.problems.length);
}, 40_000);

test("an app that says 401 is not taken for a lost ChatGPT login", async () => {
  // A made-up sign-in, so Koup can ask the made-up ChatGPT.
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url"), token = `${part({})}.${part({ exp: Date.now() / 1000 + 90_000 })}.x`;
  await Bun.write(`${koup.root}/data/auth.json`, JSON.stringify({ providers: { "openai-codex": { tokens: { access_token: token, refresh_token: "" } } } }));
  full = false;
  const job = koup.fake.jobs.get(profile)![0]!, task = (await others("olga", ads)).find((row) => row.title === "Daily report")!, before = fixes(await chatOf("olga", task.id)).length;
  await koup.fake.runJob(profile, job.id, "The sheet said: 401 Unauthorized", true);
  const chat = await until(() => chatOf("olga", task.id), (now) => fixes(now).length === before + 1);
  expect(fixes(chat).at(-1).text).toContain("401 Unauthorized");
  expect((await care("olga")).problems.filter((item: any) => /ChatGPT/.test(item.text))).toEqual([]);
}, 40_000);
