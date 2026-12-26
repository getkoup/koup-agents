// A stand-in for Hermes with no AI and no login, for tests and for looking at the screens. It answers with fixed text.
// "bun tests/fake-hermes.ts" starts a whole Koup on it, in an empty temp folder. See README.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";

type Message = { id: number; role: string; content: string; timestamp: number; tool_name?: string; tool_call_id?: string; tool_calls?: unknown[] };
type Job = { id: string; name: string; prompt: string; schedule_display: string; enabled: boolean; next_run_at: string | null; last_run_at: string | null; last_status: string | null };
const sleep = Bun.sleep;

/** Says what Hermes says when someone connects ChatGPT. It waits for the file "allow" instead of a person, and saves what is in it. */
const SIGN_IN = (root: string) => `if [ "$1 $2" = "auth add" ]; then printf 'To continue, follow these steps:\\n\\n  1. Open this URL in your browser:\\n     \\033[94mhttps://auth.openai.com/codex/device\\033[0m\\n\\n  2. Enter this code:\\n     \\033[94mTEST-12345\\033[0m\\n\\nWaiting for sign-in...\\n'\nwhile [ ! -f "${root}/allow" ]; do sleep 0.1; done\nmkdir -p "${root}/data"; cat "${root}/allow" > "${root}/data/auth.json"; rm "${root}/allow"; fi\n[ "$1 $2" = "auth remove" ] && echo "$4" >> "${root}/removed"\n`;
export function startFake(root: string, port: number) {
  const profiles = join(root, "data/profiles"), chats = new Map<string, Message[]>(), jobs = new Map<string, Job[]>(), runs = new Map<string, { events: object[]; status: string }>();
  const key = (profile: string, id: string) => `${profile}/${id}`;
  const keys = new Map<string, string>(), tries: string[] = [], mode = { now: "normal" as "normal" | "busy" | "full" | "broken", wake: "[SILENT]", wakes: [] as string[] };
  let count = 0;
  mkdirSync(profiles, { recursive: true });
  writeFileSync(join(root, "h"), `#!/bin/sh\n[ "$1 $2" = "profile create" ] && mkdir -p "${profiles}/$3"\n[ "$1 $2" = "profile delete" ] && rm -rf "${profiles}/$3"\n[ "$4" = "refresh-prompts" ] && echo "$2" >> "${root}/refreshed"\n${SIGN_IN(root)}exit 0\n`, { mode: 0o700 });

  const koup = async (profile: string, method: string, params: object = {}) => {
    const { url, headers } = parse(readFileSync(join(profiles, profile, "config.yaml"), "utf8")).mcp_servers.koup;
    return (await (await fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json() as any).result;
  };
  /** Like Hermes, it connects each profile to Koup's tools by itself. */
  const known = new Set<string>(), connect = setInterval(async () => {
    for (const profile of readdirSync(profiles)) if (!known.has(profile) && existsSync(join(profiles, profile, "config.yaml"))) { known.add(profile); await koup(profile, "tools/list").catch(() => known.delete(profile)); }
  }, 200);

  /** Like Hermes, each profile has its own database, which Koup also reads. */
  const stores = new Map<string, Database>(), store = (profile: string) => {
    let db = stores.get(profile);
    if (!db) {
      stores.set(profile, db = new Database(join(profiles, profile, "state.db"), { create: true }));
      db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, parent_session_id TEXT, end_reason TEXT, model TEXT, input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, cache_read_tokens INTEGER DEFAULT 0, cache_write_tokens INTEGER DEFAULT 0, api_call_count INTEGER DEFAULT 0, started_at REAL, ended_at REAL, last_activity_at REAL);
        CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL, finish_reason TEXT, display_order INTEGER, display_metadata TEXT, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0, _compressed_summary INTEGER DEFAULT 0)`);
    }
    return db;
  };
  const add = (id: string, message: Omit<Message, "id" | "timestamp">) => {
    const list = chats.get(id) ?? [], row = { id: ++count, timestamp: Date.now() / 1000, ...message }, [profile, chat] = id.split("/") as [string, string];
    chats.set(id, list); list.push(row);
    store(profile).query("INSERT OR IGNORE INTO sessions (id, source, model, started_at) VALUES (?, 'api_server', 'gpt-6.2-sol', ?)").run(chat, row.timestamp);
    if (row.role === "assistant") store(profile).query("UPDATE sessions SET input_tokens = input_tokens + 900, output_tokens = output_tokens + 100, cache_read_tokens = cache_read_tokens + 4000, api_call_count = api_call_count + 1, last_activity_at = ? WHERE id = ?").run(row.timestamp, chat);
    store(profile).query("INSERT INTO messages (id, session_id, role, content, tool_call_id, tool_calls, tool_name, timestamp, display_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(row.id, chat, row.role, row.content, row.tool_call_id ?? null, row.tool_calls ? JSON.stringify(row.tool_calls) : null, row.tool_name ?? null, row.timestamp, row.id);
  };
  async function answer(profile: string, chat: string, runId: string, input: string) {
    const run = runs.get(runId)!, text = input.replace(/^<koup-notes>[\s\S]*?<\/koup-notes>\n\n/, "").replace(/\n\n<koup-files>[\s\S]*$/, ""), id = key(profile, chat);
    const tool = async (name: string, args: object, work: () => Promise<string>) => {
      const call = `c${++count}`;
      run.events.push({ event: "tool.started", tool: name, tool_call_id: call, preview: "" });
      add(id, { role: "assistant", content: "", tool_calls: [{ id: call, function: { name, arguments: JSON.stringify(args) } }] });
      await sleep(150);
      const result = await work();
      add(id, { role: "tool", tool_name: name, tool_call_id: call, content: result });
      run.events.push({ event: "tool.completed", tool: name, tool_call_id: call });
      return result;
    };
    const ask = async (name: string, args: object) => tool(`mcp__koup__${name}`, args, async () => (await koup(profile, "tools/call", { name, arguments: args })).content[0].text);
    let said = "This is a test copy without AI, so I can only give fixed answers.";
    add(id, { role: "user", content: input });
    await sleep(100);
    // "do artifact {...}" calls one of Koup's tools. "task Name" makes a schedule. "wait 900" takes its time.
    const asked = text.match(/^(?:@.* )?do (\w+) (\{[\s\S]*\})$/), task = text.match(/(?:^task |\bevery (?:hour|morning|day|evening|week)\b)(.*)/i);
    // "swap A and B" makes two bots of a group write to each other without an end.
    const swap = text.match(/swap (.+) and (.+)$/);
    // A check-in finds nothing, unless a test says so. "break" ends in the middle, like after a crash.
    if (input.startsWith("<koup-notes>\nKoup woke you up")) { said = mode.wake; mode.wakes.push(text); }
    else if (text.startsWith("break")) { run.status = "failed"; run.events.push({ event: "run.failed", error: text.slice(6) || "The connection broke" }); return; }
    else if (swap) said = `@${swap[2]} swap ${swap[2]} and ${swap[1]}`;
    else if (asked) said = await ask(asked[1]!, JSON.parse(asked[2]!));
    // "picture cat" makes a picture the way Hermes does, "picture cat named" also says where it is.
    else if (/^picture \w+( named)?$/.test(text)) {
      const [, name, named] = text.split(" "), folder = join(profiles, profile, "cache/generated/images"), file = `openai_codex_${name}.png`;
      await tool("image_generate", { prompt: name }, async () => { mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, file), PNG); return JSON.stringify({ success: true, image: join(folder, file), host_image: join(folder, file), agent_visible_image: `/root/.hermes/cache/generated/images/${file}` }); });
      said = named ? `Here it is: /root/.hermes/cache/generated/images/${file}` : "Here it is.";
    } else if (text === "instructions") said = readFileSync(join(profiles, profile, "SOUL.md"), "utf8");
    else if (text === "input" || text.endsWith(" input")) said = input;
    else if (/(^|\s)say /.test(text)) said = text.replace(/^[\s\S]*?(^|\s)say /, "").replaceAll("(at)", "@");
    else if (task) {
      const job: Job = { id: `job${++count}`, name: text.startsWith("task ") ? task[1]! : text.slice(0, 40), prompt: text, schedule_display: "every 60m", enabled: true, next_run_at: new Date(Date.now() + 3_600_000).toISOString(), last_run_at: null, last_status: null };
      await tool("cronjob", { action: "create" }, async () => { jobs.set(profile, [...jobs.get(profile) ?? [], job]); return JSON.stringify({ success: true, job_id: job.id, name: job.name }); });
      said = `I made the schedule "${job.name}".`;
    } else if (/^wait \d+$/.test(text)) await sleep(Number(text.slice(5)));
    run.events.push({ event: "message.delta", delta: said });
    add(id, { role: "assistant", content: said });
    run.status = "completed"; run.events.push({ event: "run.completed" });
  }
  /** What a scheduled run does: it works without a chat and leaves its result in a file. */
  /** A scheduled run that calls one of Koup's tools. Like in Hermes, only the running job's record says which job it is. */
  async function jobCalls(profile: string, jobId: string, name: string, args: object) {
    const db = store(profile), chat = `local-${++count}`, call = `c${++count}`, now = Date.now() / 1000, file = join(profiles, profile, "cron/executions.db");
    mkdirSync(join(profiles, profile, "cron"), { recursive: true });
    const records = new Database(file, { create: true });
    records.exec("CREATE TABLE IF NOT EXISTS executions (id TEXT PRIMARY KEY, job_id TEXT, status TEXT)");
    records.query("INSERT INTO executions VALUES (?, ?, 'running')").run(chat, jobId);
    db.query("INSERT INTO sessions (id, source, started_at) VALUES (?, 'cron', ?)").run(chat, now);
    const add = (role: string, content: string, calls: string | null, answers: string | null) => db.query("INSERT INTO messages (id, session_id, role, content, tool_calls, tool_call_id, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)").run(++count, chat, role, content, calls, answers, now);
    add("assistant", "", JSON.stringify([{ id: call, function: { name: `mcp__koup__${name}`, arguments: JSON.stringify(args) } }]), null);
    const said = (await koup(profile, "tools/call", { name, arguments: args })).content[0].text as string;
    add("tool", said, null, call);
    records.query("UPDATE executions SET status = 'completed' WHERE id = ?").run(chat); records.close();
    return said;
  }
  async function runJob(profile: string, jobId: string, text: string, failed = false) {
    const job = jobs.get(profile)!.find((item) => item.id === jobId)!, folder = join(profiles, profile, "cron/output", jobId);
    mkdirSync(folder, { recursive: true });
    job.last_run_at = new Date().toISOString(); job.last_status = failed ? "error" : "ok";
    if (failed) return writeFileSync(join(folder, `${++count}.md`), `# Cron Job: ${job.name} (FAILED)\n\n## Error\n\n${text}\n`);
    writeFileSync(join(folder, `${++count}.md`), `# Cron Job: ${job.name}\n\n**Response Characters:** ${text.length}\n\n## Response\n\n${text}\n`);
  }

  const server = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/health") return Response.json({ status: "ok" });
    const [, profile = "", rest = ""] = path.match(/^\/p\/([^/]+)(\/.*)$/) ?? [];
    const body: any = request.method === "POST" ? await request.json().catch(() => ({})) : {}, part = rest.split("/");
    // For tests: "busy" starts the work but answers very late, "full" has no free place, "broken" refuses.
    if (rest === "/v1/runs") {
      const sent = request.headers.get("Idempotency-Key") ?? "", same = keys.get(sent);
      tries.push(sent);
      if (same) return Response.json({ run_id: same });
      if (mode.now === "full") return Response.json({ error: { message: "Too many concurrent runs (max 8)" } }, { status: 429 });
      // In the demo a message that starts with "refuse" fails the first time.
      if (mode.now === "broken" || (/^refuse\b/i.test(body.input) && tries.filter((item) => item === sent).length === 1)) return Response.json({ error: { message: "Not allowed" } }, { status: 400 });
      const late = mode.now === "busy" || /^slow\b/i.test(body.input);
      const id = `run${++count}`; keys.set(sent, id); runs.set(id, { events: [], status: "running" }); void answer(profile, body.session_id, id, body.input).catch((error) => { const run = runs.get(id)!; run.status = "failed"; run.events.push({ event: "run.failed", error: String(error) }); });
      // Longer than Koup waits for one try. In the demo a message that starts with "slow" shows this.
      if (late) await sleep(22_000);
      return Response.json({ run_id: id });
    }
    if (rest.startsWith("/v1/runs/")) {
      const run = runs.get(part[3]!);
      if (!run) return Response.json({ error: "no run" }, { status: 404 });
      if (part[4] === "stop") { run.status = "cancelled"; run.events.push({ event: "run.cancelled" }); return Response.json({}); }
      if (part[4] !== "events") return Response.json({ status: run.status });
      return new Response(new ReadableStream({ async start(stream) {
        for (let seq = 0; ;) { while (seq < run.events.length) stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ seq: seq, ...run.events[seq++] })}\n\n`)); if (run.status !== "running") break; await sleep(20); }
        stream.close();
      } }), { headers: { "Content-Type": "text/event-stream" } });
    }
    if (mode.now === "busy" && request.method === "GET" && rest.startsWith("/api/")) await sleep(22_000);
    if (rest.startsWith("/api/sessions/")) { const id = key(profile, part[3]!); if (!chats.has(id)) return Response.json({ error: "no session" }, { status: 404 }); if (request.method === "DELETE") { chats.delete(id); store(profile).query("DELETE FROM messages WHERE session_id = ?").run(part[3]!); store(profile).query("DELETE FROM sessions WHERE id = ?").run(part[3]!); return Response.json({}); } return Response.json({ data: chats.get(id) }); }
    if (rest === "/api/jobs") return Response.json({ jobs: jobs.get(profile) ?? [] });
    if (rest.startsWith("/api/jobs/")) {
      const mine = jobs.get(profile) ?? [], job = mine.find((item) => item.id === part[3]);
      if (!job) return Response.json({ error: "no job" }, { status: 404 });
      if (request.method === "DELETE") jobs.set(profile, mine.filter((item) => item !== job)); else job.enabled = part[4] === "resume";
      return Response.json({});
    }
    if (rest === "/v1/skills") {
      // Like Hermes: own skills first, then the shared folders, without the ones that are off.
      const { skills } = parse(readFileSync(join(profiles, profile, "config.yaml"), "utf8")), data = new Map([[`skill-of-${profile}`, { name: `skill-of-${profile}`, description: "A test skill" }]]);
      for (const folder of [join(profiles, profile, "skills"), ...skills.external_dirs]) for (const file of new Bun.Glob("**/SKILL.md").scanSync(folder)) { const head = parse(readFileSync(join(folder, file), "utf8").split("---")[1]!); if (!data.has(head.name) && !skills.disabled.includes(head.name)) data.set(head.name, head); }
      return Response.json({ data: [...data.values()] });
    }
    return Response.json({ error: "not in the fake" }, { status: 404 });
  } });
  return { runJob, jobCalls, jobs, mode, tries, chats, stop: () => { clearInterval(connect); void server.stop(true); } };
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
export const koupEnv = (root: string, port: number) => ({ ...process.env, NODE_ENV: "production", KOUP_HERMES_ROOT: root, KOUP_DATA_DIR: join(root, "koup"), KOUP_PORT: String(port), KOUP_HOST: "127.0.0.1", KOUP_PUBLIC_URL: `http://127.0.0.1:${port}`, KOUP_HERMES_URL: `http://127.0.0.1:${port + 20}`, KOUP_LIVE_ENV: "/nonexistent",
  // Only a copy that is started with KOUP_CONNECT_ROOT makes real sign-ins at apps.
  ...(process.env.KOUP_CONNECT_ROOT ? {} : { KOUP_CONNECT_COMMAND: join(import.meta.dir, "fake-connect.ts") }) });
/** Starts Koup on the fake, with the owner Olga and the people Maya and Ben. Everyone's password is "test-password". */
export async function startKoup(port: number) {
  const root = mkdtempSync(join(tmpdir(), "koup-fake-")), fake = startFake(root, port + 20), env = koupEnv(root, port), app = join(import.meta.dir, "..");
  const open = async () => {
    const child = Bun.spawn(["bun", "src/server.ts"], { cwd: app, env, stdout: "inherit", stderr: "inherit" });
    for (let i = 0; i < 100 && !await fetch(`http://127.0.0.1:${port}/api/me`).then(() => true, () => false); i++) await sleep(100);
    return child;
  };
  let server = await open();
  const seed = `import { run, newId, seal } from "./src/db.ts"; import { createUser } from "./src/people.ts"; import { connectedProfiles } from "./src/live.ts"; import { PRACTICE_URL } from "./src/practice-meta.ts"; import { TEST_META_URL } from "./src/test-meta.ts";
    // The running server sees the profiles connect, this small program does not, so it must not wait for that.
    connectedProfiles.has = () => true;
    const ids = []; for (const [name, role] of [["Olga","owner"],["Maya","user"],["Ben","user"]]) ids.push((await createUser({ name, email: name.toLowerCase() + "@koup.test", role, password: "test-password" })).id);
    const meta = newId(), own = newId();
    run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, NULL, 'Meta Ads (practice)', ?, 1, ?, 'connected', ?)", meta, PRACTICE_URL, seal({}), Date.now());
    run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, ?, 'My own app', ?, 1, ?, 'connected', ?)", own, ids[0], PRACTICE_URL, seal({}), Date.now());
    run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at, off) VALUES (?, NULL, 'Test Meta', ?, 1, ?, 'connected', ?, 1)", newId(), TEST_META_URL, seal({}), Date.now());
    run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 1)", meta, ids[1]);`;
  const seeded = Bun.spawnSync(["bun", "-e", seed], { cwd: app, env });
  if (seeded.exitCode) throw new Error(seeded.stderr.toString());
  return { root, fake, url: `http://127.0.0.1:${port}`, restart: async () => { server.kill(9); await server.exited; server = await open(); }, signal: (name: NodeJS.Signals) => server.kill(name), stop: () => { server.kill(); fake.stop(); } };
}

if (import.meta.main) {
  const koup = await startKoup(Number(process.env.KOUP_PORT ?? 4600));
  console.log(`Test copy at ${koup.url}. Log in as olga@koup.test, maya@koup.test or ben@koup.test with the password test-password.`);
  // Each task gives a result a few seconds after it was made.
  const ran = new Set<string>();
  setInterval(() => { for (const [profile, jobs] of koup.fake.jobs) for (const job of jobs) if (!ran.has(job.id)) { ran.add(job.id); setTimeout(() => void koup.fake.runJob(profile, job.id, `This is a fixed test result for "${job.name}". A real bot would write its report here.`), 8000); } }, 1000);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { koup.stop(); process.exit(0); });
}
