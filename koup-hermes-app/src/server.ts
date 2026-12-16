import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import index from "../web/index.html";
import { addMessage, deleteArtifact, getArtifact, getSaved, listArtifacts, listVersions, PHOTOS, serveArtifact, setSaved } from "./artifacts.ts";
import { config, EFFORTS, TOOLS } from "./config.ts";
import { DEFAULT_MODEL, hasModel, keepModelsFresh, listSkills, models, skillCommands, skillNote } from "./models.ts";
import { all, audit, newId, one, run, seal, type Chat, type Mcp, type Note, type User } from "./db.ts";
import { deleteOld, saveUpload, serveFile } from "./files.ts";
import { deleteMemory, hermes, HermesError, listMemory, writeProfileConfig } from "./hermes.ts";
import { listen, liveRuns, publish } from "./live.ts";
import { connect, finishSignIn, forgetTools } from "./outbound.ts";
import { createUser, hashPassword } from "./people.ts";
import { DATA_URL } from "./koup-data.ts";
import { PRACTICE_URL } from "./practice-meta.ts";
import { accessFor, answerConfirm, handleMcp } from "./proxy.ts";
import { artifactsFor, chatItems, getChat, getUser, newChat, resumeRuns, startRun, stopRun } from "./runs.ts";
import { listJobs, startScheduleDelivery } from "./schedules.ts";

class Problem extends Error { constructor(message: string, readonly status = 400) { super(message); } }
type Req = Bun.BunRequest<any>;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const json = (value: unknown = { ok: true }) => Response.json(value);

function currentUser(req: Req) {
  const token = req.cookies.get("koup_login");
  const user = token ? one<User>("SELECT users.* FROM users JOIN logins ON logins.user_id = users.id WHERE token_hash = ? AND expires_at > ? AND active = 1", hash(token), Date.now()) : null;
  if (!user) throw new Problem("Please log in.", 401);
  return user;
}
function checkOrigin(req: Request) {
  const origin = req.headers.get("origin"), site = req.headers.get("sec-fetch-site");
  if ((origin && new URL(origin).host !== req.headers.get("host")) || (site && !["same-origin", "none"].includes(site))) throw new Problem("Request refused.", 403);
}
const failed = (error: unknown) => {
  if (error instanceof Problem || error instanceof HermesError) return Response.json({ error: error.message }, { status: error instanceof HermesError && error.status === 401 ? 502 : error.status });
  if (error instanceof z.ZodError) return Response.json({ error: error.issues[0]?.message ?? "Check what you typed." }, { status: 400 });
  console.error(error);
  return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
};
type Handler = (req: Req, user: User) => unknown;
const guard = (handler: Handler) => async (req: Req) => {
  try {
    if (req.method !== "GET") checkOrigin(req);
    const result = await handler(req, currentUser(req));
    return result instanceof Response ? result : json(result);
  } catch (error) { return failed(error); }
};
const owner = (handler: Handler) => guard((req, user) => {
  if (user.role !== "owner") throw new Problem("Only the owner can do this.", 403);
  return handler(req, user);
});
async function read<T>(req: Req, shape: z.ZodType<T>) {
  try { return shape.parse(await req.json()); } catch (error) { if (error instanceof SyntaxError) throw new Problem("Bad request."); throw error; }
}
const myChat = (user: User, id: string) => { const chat = getChat(id); if (!chat || chat.user_id !== user.id) throw new Problem("Chat not found.", 404); return chat; };
/** The owner can look at everyone's artifacts, but only the person who has one can delete it. */
const openArtifact = (user: User, id: string) => { const found = getArtifact(id); if (!found || (found.user_id !== user.id && user.role !== "owner")) throw new Problem("This artifact was deleted.", 404); return found; };
const myArtifact = (user: User, id: string) => { const found = openArtifact(user, id); if (found.user_id !== user.id) throw new Problem("Only the person who made it can do this.", 403); return found; };
const person = (id: string) => { const found = getUser(id); if (!found) throw new Problem("Person not found.", 404); return found; };
const showUser = (user: User) => ({ id: user.id, name: user.name, email: user.email, role: user.role, color: user.color, dark: Boolean(user.dark), shade: user.shade, active: Boolean(user.active) });
const chatList = (user: User) => all<Chat>("SELECT * FROM chats WHERE user_id = ? ORDER BY updated_at DESC", user.id)
  .map((chat) => ({ id: chat.id, title: chat.title, model: chat.model, effort: chat.effort, unread: Boolean(chat.unread), at: chat.updated_at, busy: liveRuns.has(chat.id) }));
const showMcp = (mcp: Mcp) => ({ id: mcp.id, name: mcp.name, url: mcp.url === PRACTICE_URL ? "Practice data inside Koup" : mcp.url === DATA_URL ? "Koup's own data, read-only" : mcp.url, status: mcp.status, practice: mcp.url === PRACTICE_URL });

const modelShape = z.string().max(100).refine(hasModel, "This model is not available any more. Choose another one.");
const effortShape = z.enum(EFFORTS);
const password = z.string().min(8, "Use at least 8 characters for the password.").max(200);
const attempts = new Map<string, { count: number; until: number }>();
const wrongHash = await hashPassword(randomBytes(16).toString("hex"));

async function login(req: Req) {
  try {
    checkOrigin(req);
    const body = await read(req, z.object({ email: z.string().max(200), password: z.string().max(200) }));
    const key = body.email.trim().toLowerCase(), tries = attempts.get(key);
    if (tries && tries.until > Date.now() && tries.count >= 8) throw new Problem("Too many tries. Wait 10 minutes.", 429);
    const user = one<User>("SELECT * FROM users WHERE email = ? AND active = 1", key);
    const right = await Bun.password.verify(body.password, user?.password_hash ?? wrongHash);
    if (!user || !right) {
      if (attempts.size > 5000) attempts.clear();
      attempts.set(key, { count: (tries && tries.until > Date.now() ? tries.count : 0) + 1, until: Date.now() + 600_000 });
      throw new Problem("That email or password is not right.", 401);
    }
    attempts.delete(key);
    const token = randomBytes(32).toString("base64url"), days = 14 * 86_400;
    run("DELETE FROM logins WHERE expires_at < ?", Date.now());
    run("INSERT INTO logins (token_hash, user_id, expires_at) VALUES (?, ?, ?)", hash(token), user.id, Date.now() + days * 1000);
    req.cookies.set("koup_login", token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: days, secure: config.publicUrl.startsWith("https:") });
    return json(showUser(user));
  } catch (error) { return failed(error); }
}

function events(req: Req, user: User) {
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const unlisten = listen(user.id, (event) => send(`data: ${JSON.stringify(event)}\n\n`));
      const timer = setInterval(() => send('data: {"type":"ping"}\n\n'), 20_000);
      stop = () => { unlisten(); clearInterval(timer); };
      req.signal.addEventListener("abort", () => { stop(); try { controller.close(); } catch { /* already closed */ } });
      send('data: {"type":"hello"}\n\n');
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
}

const messageShape = z.object({
  text: z.string().trim().max(100_000), files: z.array(z.string().startsWith("/workspace/uploads/").max(300).regex(/^[^\n]*$/)).max(10).default([]),
  model: modelShape, effort: effortShape,
}).refine((body) => body.text || body.files.length, "Write a message first.");

async function send(req: Req, user: User) {
  const body = await read(req, messageShape);
  // Without the list of skills the message still goes out, as normal text.
  const skill = body.text.startsWith("/") ? skillNote(body.text, await skillCommands(user).catch(() => [])) : null;
  let chat = req.params.id ? myChat(user, req.params.id) : null;
  const created = !chat;
  chat ??= newChat(user, body.text || "Files", body.model, body.effort);
  run("UPDATE chats SET model = ?, effort = ? WHERE id = ?", body.model, body.effort, chat.id);
  try { await startRun(user, getChat(chat.id)!, body.text || "Please look at the attached files.", body.files, skill ? [skill] : []); }
  catch (error) { if (created) run("DELETE FROM chats WHERE id = ?", chat.id); throw error; }
  return { id: chat.id };
}

/** A button inside an artifact: "ask" starts the agent in the artifact's chat, "tell" waits for the person's next message. */
async function fromArtifact(req: Req, user: User) {
  const found = myArtifact(user, req.params.id);
  const body = await read(req, z.object({ kind: z.enum(["ask", "tell"]), text: z.string().trim().min(1).max(4000), data: z.json().optional() }));
  if (JSON.stringify(body.data ?? null).length > 50_000) throw new Problem("This is too much to send from an artifact.");
  let chat = found.chat_id ? getChat(found.chat_id) : null;
  if (body.kind === "ask" && chat && liveRuns.has(chat.id)) throw new Problem("The agent is still answering. Try again when it is done.", 409);
  const created = !chat;
  if (!chat) {
    chat = newChat(user, found.title, DEFAULT_MODEL, "medium");
    run("UPDATE artifacts SET chat_id = ? WHERE id = ?", chat.id, found.id);
  }
  const message = addMessage(found.id, body.kind, body.text, body.data);
  if (body.kind === "ask") try { await startRun(user, chat, body.text, []); }
    catch (error) { run("DELETE FROM artifact_messages WHERE id = ?", message); if (created) run("DELETE FROM chats WHERE id = ?", chat.id); throw error; }
  else publish(user.id, { type: "chats" });
  return { chatId: chat.id };
}

/** Adds an app and connects it. If it needs a sign-in, the person gets that app's own sign-in page. */
async function addMcp(ownerId: string | null, name: string, url: string, key: string | undefined, uploads = 0) {
  let link: URL;
  try { link = new URL(url); } catch { throw new Problem("That link does not look right."); }
  if (!["https:", "http:"].includes(link.protocol) || link.username || link.password) throw new Problem("The link must start with https://");
  if (one("SELECT 1 AS found FROM mcps WHERE name = ? COLLATE NOCASE AND (owner_id IS NULL OR owner_id = ?)", name, ownerId)) throw new Problem("You already have an app with that name.");
  const id = newId(), header = key?.trim() ? (/^\S+ \S/.test(key.trim()) ? key.trim() : `Bearer ${key.trim()}`) : undefined;
  run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'error', ?)", id, ownerId, name, link.href, uploads, seal(header ? { header } : {}), Date.now());
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", id)!;
  try { return { id, ...await connect(mcp) }; }
  catch (error) { run("DELETE FROM mcps WHERE id = ?", id); throw new Problem(`Could not connect: ${(error as Error).message.slice(0, 200)}`); }
}
const mcpShape = z.object({ name: z.string().trim().min(1, "Add a name.").max(60), url: z.string().trim().min(1, "Paste the link.").max(2000), key: z.string().max(5000).optional() });

async function noteAnswer(req: Req, user: User) {
  const note = one<Note>("SELECT notes.* FROM notes JOIN chats ON chats.id = notes.chat_id WHERE notes.id = ? AND chats.user_id = ?", req.params.id, user.id);
  if (!note) throw new Problem("This card is gone.", 404);
  const body = await read(req, z.object({ yes: z.boolean(), key: z.string().max(5000).optional() }));
  if (note.kind === "confirm") { await answerConfirm(user, note, body.yes); return; }
  if (note.kind !== "add_app") throw new Problem("This card has no buttons.");
  const data = JSON.parse(note.data);
  if (data.status !== "waiting") return;
  const save = (patch: object, agentText: string | null) => run("UPDATE notes SET data = ?, agent_text = ? WHERE id = ?", JSON.stringify({ ...data, ...patch }), agentText, note.id);
  if (!body.yes) { save({ status: "declined" }, `The person chose not to add ${data.name}.`); return; }
  const result = await addMcp(user.id, data.name, data.url, body.key);
  audit(user.id, "app_added", { name: data.name, url: data.url });
  save({ status: result.status === "connected" ? "done" : "sign_in", mcpId: result.id }, `${data.name} was added to this person's apps.${result.status === "connected" ? " It is ready to use." : " They still have to finish signing in."}`);
  return result;
}

const personView = (target: User) => ({
  ...showUser(target), profile: target.profile, chats: chatList(target), memory: listMemory(target),
  tools: TOOLS.map((tool) => ({ id: tool.id, label: tool.label, on: !one("SELECT 1 AS found FROM tools_off WHERE user_id = ? AND tool = ?", target.id, tool.id) })),
  apps: all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").map((mcp) => ({ ...showMcp(mcp), ...accessFor(target, mcp) })),
  ownApps: all<Mcp>("SELECT * FROM mcps WHERE owner_id = ? ORDER BY name", target.id).map(showMcp),
});

const jobFor = async (target: User, id: string) => { if (!(await listJobs(target)).some((job) => job.id === id)) throw new Problem("Schedule not found.", 404); return id; };
const changeJob = async (req: Req, target: User) => {
  const id = await jobFor(target, req.params.job);
  if (req.method === "DELETE") await hermes(target, `/api/jobs/${id}`, { method: "DELETE" });
  else await hermes(target, `/api/jobs/${id}/${(await read(req, z.object({ on: z.boolean() }))).on ? "resume" : "pause"}`, { method: "POST", body: "{}" });
};
const memoryShape = z.object({ kind: z.enum(["memory", "user"]), text: z.string() });

const server = Bun.serve({
  hostname: config.host, port: config.port, idleTimeout: 0, maxRequestBodySize: config.maxUploadBytes + 1024 * 1024, development: process.env.NODE_ENV !== "production",
  routes: {
    "/": index, "/chat/:id": index, "/schedules": index, "/artifacts": index, "/settings": index, "/settings/*": index,
    "/mcp": handleMcp,
    "/api/login": { POST: login },
    "/api/logout": { POST: guard((req) => { run("DELETE FROM logins WHERE token_hash = ?", hash(req.cookies.get("koup_login")!)); req.cookies.delete("koup_login"); }) },
    "/api/me": {
      GET: guard((_req, user) => ({ ...showUser(user), models: models(), defaultModel: DEFAULT_MODEL, tools: TOOLS.map(({ id, label }) => ({ id, label })) })),
      PATCH: guard(async (req, user) => {
        const body = await read(req, z.object({ color: z.enum(["green", "blue", "plum", "orange", "mono"]), dark: z.boolean(), shade: z.enum(["grey", "charcoal", "black"]) }).partial());
        run("UPDATE users SET color = ?, dark = ?, shade = ? WHERE id = ?", body.color ?? user.color, Number(body.dark ?? user.dark), body.shade ?? user.shade, user.id);
      }),
    },
    "/api/password": { POST: guard(async (req, user) => {
      const body = await read(req, z.object({ current: z.string(), next: password }));
      if (!await Bun.password.verify(body.current, user.password_hash)) throw new Problem("Your current password is not right.");
      run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(body.next), user.id);
      run("DELETE FROM logins WHERE user_id = ? AND token_hash <> ?", user.id, hash(req.cookies.get("koup_login")!));
    }) },
    "/api/events": { GET: guard(events) },
    "/api/chats": { GET: guard((_req, user) => chatList(user)), POST: guard(send) },
    "/api/chats/:id": {
      GET: guard(async (req, user) => {
        const chat = myChat(user, req.params.id);
        run("UPDATE chats SET unread = 0 WHERE id = ?", chat.id);
        // Read after the history, so an answer that finished meanwhile is not shown twice.
        const items = await chatItems(user, chat.id), live = liveRuns.get(chat.id);
        const last = one<{ status: string; error: string | null }>("SELECT status, error FROM runs WHERE chat_id = ? ORDER BY started_at DESC LIMIT 1", chat.id);
        return { id: chat.id, title: chat.title, model: chat.model, effort: chat.effort, items, ...artifactsFor(user, chat.id, items), live: live ? { text: live.text, steps: live.steps } : null, last };
      }),
      PATCH: guard(async (req, user) => { const chat = myChat(user, req.params.id); run("UPDATE chats SET title = ? WHERE id = ?", (await read(req, z.object({ title: z.string().trim().min(1).max(60) }))).title, chat.id); }),
      DELETE: guard(async (req, user) => {
        const chat = myChat(user, req.params.id);
        if (liveRuns.has(chat.id)) throw new Problem("Stop the answer first.", 409);
        try { await hermes(user, `/api/sessions/${chat.id}`, { method: "DELETE" }); } catch (error) { if (!(error instanceof HermesError && error.status === 404)) throw error; }
        run("UPDATE schedules SET chat_id = NULL WHERE chat_id = ?", chat.id);
        run("DELETE FROM chats WHERE id = ?", chat.id);
        audit(user.id, "chat_deleted", { title: chat.title });
      }),
    },
    "/api/chats/:id/messages": { POST: guard(send) },
    "/api/chats/:id/stop": { POST: guard((req, user) => stopRun(user, myChat(user, req.params.id).id)) },
    "/api/notes/:id": { POST: guard(noteAnswer) },
    "/api/files": {
      GET: guard((req, user) => {
        const query = new URL(req.url).searchParams, target = query.get("person");
        if (target && user.role !== "owner") throw new Problem("Only the owner can do this.", 403);
        return serveFile(target ? person(target) : user, query.get("path") ?? "", req.headers.get("range"));
      }),
      POST: guard(async (req, user) => {
        const file = (await req.formData()).get("file");
        if (!(file instanceof File)) throw new Problem("Choose a file.");
        return { path: await saveUpload(user, file) };
      }),
    },
    "/api/artifacts": { GET: guard((_req, user) => listArtifacts(user)) },
    "/api/artifacts/:id": {
      GET: guard((req, user) => {
        const found = openArtifact(user, req.params.id);
        if (found.user_id !== user.id) audit(user.id, "artifact_viewed", { person: found.user_id, artifact: found.id });
        return { id: found.id, title: found.title, kind: found.kind, mime: found.mime, chatId: found.chat_id, mine: found.user_id === user.id, changed: Object.keys(getSaved(found.id).saved).length > 0, versions: listVersions(found.id) };
      }),
      DELETE: guard((req, user) => {
        const found = myArtifact(user, req.params.id);
        deleteArtifact(found.id);
        audit(user.id, "artifact_deleted", { title: found.title });
      }),
    },
    // What the person types into an artifact. It belongs to the artifact, so every version shows it.
    "/api/artifacts/:id/saved": {
      PUT: guard(async (req, user) => {
        const found = myArtifact(user, req.params.id), shape = z.record(z.string().max(200), z.json());
        const body = await read(req, z.object({ saved: shape, was: shape }));
        if (JSON.stringify(body).length > 1_000_000) throw new Problem("This is too much to save inside an artifact.");
        setSaved(found.id, body);
      }),
      DELETE: guard((req, user) => { setSaved(myArtifact(user, req.params.id).id, { saved: {}, was: {} }); }),
    },
    "/api/artifacts/:id/say": { POST: guard(fromArtifact) },
    "/api/artifacts/:id/:version": { GET: guard((req, user) => serveArtifact(openArtifact(user, req.params.id), Number(req.params.version), new URL(req.url).searchParams)) },
    "/api/schedules": { GET: guard((_req, user) => listJobs(user)) },
    "/api/schedules/:job": { PATCH: guard(changeJob), DELETE: guard(changeJob) },
    "/api/memory": { GET: guard((_req, user) => listMemory(user)), DELETE: guard(async (req, user) => { const body = await read(req, memoryShape); deleteMemory(user, body.kind, body.text); }) },
    "/api/skills": { GET: guard((_req, user) => listSkills(user)) },
    "/api/commands": { GET: guard((_req, user) => skillCommands(user)) },
    "/api/apps": {
      GET: guard((_req, user) => ({ mine: all<Mcp>("SELECT * FROM mcps WHERE owner_id = ? ORDER BY name", user.id).map(showMcp), company: all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").filter((mcp) => accessFor(user, mcp).can_use).map((mcp) => ({ ...showMcp(mcp), can_change: accessFor(user, mcp).can_change })) })),
      POST: guard(async (req, user) => { const body = await read(req, mcpShape); const result = await addMcp(user.id, body.name, body.url, body.key); audit(user.id, "app_added", { name: body.name, url: body.url }); return result; }),
    },
    "/api/apps/:id": {
      POST: guard(async (req, user) => { const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", req.params.id); if (!mcp || (mcp.owner_id !== user.id && !(mcp.owner_id === null && user.role === "owner"))) throw new Problem("App not found.", 404); return connect(mcp); }),
      DELETE: guard((req, user) => { if (!run("DELETE FROM mcps WHERE id = ? AND owner_id = ?", req.params.id, user.id).changes) throw new Problem("App not found.", 404); forgetTools(req.params.id); audit(user.id, "app_removed", { id: req.params.id }); }),
    },
    "/oauth/callback": { GET: guard(async (req, user) => {
      const query = new URL(req.url).searchParams, state = query.get("state") ?? "", mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", state.split(".")[0]);
      if (!mcp || (mcp.owner_id ?? (user.role === "owner" ? user.id : "")) !== user.id) throw new Problem("This sign-in link is not yours.", 403);
      const back = (result: string) => Response.redirect(`/settings/${mcp.owner_id ? "apps" : "company"}?${result}=${encodeURIComponent(mcp.name)}`, 303);
      const code = query.get("code");
      if (!code) return back("signin_failed");
      try { await finishSignIn(mcp, state, code); } catch (error) { console.error(`sign-in for ${mcp.name}: ${(error as Error).message}`); return back("signin_failed"); }
      return back("added");
    }) },

    "/api/people": {
      GET: owner(() => all<User>("SELECT * FROM users ORDER BY role, name").map((item) => ({ ...showUser(item), apps: Object.fromEntries(all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL").map((mcp) => [mcp.id, accessFor(item, mcp)])) }))),
      POST: owner(async (req, user) => {
        const body = await read(req, z.object({ name: z.string().trim().min(1, "Add a name.").max(60), email: z.email("Add a real email address.").max(200), password }));
        if (one("SELECT 1 AS found FROM users WHERE email = ?", body.email.toLowerCase())) throw new Problem("Someone already uses that email.");
        const added = await createUser({ ...body, role: "user" });
        audit(user.id, "person_added", { id: added.id, name: added.name });
        return showUser(added);
      }),
    },
    "/api/people/:id": {
      GET: owner((req) => personView(person(req.params.id))),
      PATCH: owner(async (req, user) => {
        const target = person(req.params.id), body = await read(req, z.object({ active: z.boolean(), password }).partial());
        if (body.active !== undefined) {
          if (target.role === "owner") throw new Problem("The owner cannot be turned off.");
          run("UPDATE users SET active = ? WHERE id = ?", Number(body.active), target.id);
          if (!body.active) for (const live of liveRuns.values()) if (live.userId === target.id) await stopRun(target, live.chatId).catch(() => {});
          if (!body.active) for (const job of await listJobs(target)) if (job.on) await hermes(target, `/api/jobs/${job.id}/pause`, { method: "POST", body: "{}" });
        }
        if (body.password) run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(body.password), target.id);
        if (body.password || body.active === false) run("DELETE FROM logins WHERE user_id = ? AND user_id <> ?", target.id, user.id);
        audit(user.id, "person_changed", { id: target.id, active: body.active, password: Boolean(body.password) });
      }),
    },
    "/api/people/:id/chats/:chat": { GET: owner(async (req, user) => {
      const target = person(req.params.id), chat = myChat(target, req.params.chat);
      audit(user.id, "chat_viewed", { person: target.id, chat: chat.id });
      const items = await chatItems(target, chat.id);
      return { title: chat.title, items, ...artifactsFor(target, chat.id, items) };
    }) },
    "/api/people/:id/artifacts": { GET: owner((req) => listArtifacts(person(req.params.id))) },
    "/api/people/:id/memory": { DELETE: owner(async (req, user) => { const target = person(req.params.id), body = await read(req, memoryShape); deleteMemory(target, body.kind, body.text); audit(user.id, "memory_deleted", { person: target.id }); }) },
    "/api/people/:id/schedules": { GET: owner((req) => listJobs(person(req.params.id))) },
    "/api/people/:id/schedules/:job": { PATCH: owner((req) => changeJob(req, person(req.params.id))), DELETE: owner((req) => changeJob(req, person(req.params.id))) },
    "/api/people/:id/apps/:app": { DELETE: owner((req, user) => { run("DELETE FROM mcps WHERE id = ? AND owner_id = ?", req.params.app, req.params.id); audit(user.id, "app_removed", { person: req.params.id, id: req.params.app }); }) },
    "/api/people/:id/tools": { PATCH: owner(async (req, user) => {
      const target = person(req.params.id), body = await read(req, z.object({ tool: z.enum(TOOLS.map((tool) => tool.id) as [string, ...string[]]), on: z.boolean() }));
      if (body.on) run("DELETE FROM tools_off WHERE user_id = ? AND tool = ?", target.id, body.tool); else run("INSERT OR IGNORE INTO tools_off (user_id, tool) VALUES (?, ?)", target.id, body.tool);
      writeProfileConfig(target);
      audit(user.id, "tool_changed", { person: target.id, ...body });
    }) },
    "/api/people/:id/access": { PATCH: owner(async (req, user) => {
      const target = person(req.params.id), body = await read(req, z.object({ app: z.string(), can_use: z.boolean().optional(), can_change: z.boolean().optional() }));
      const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ? AND owner_id IS NULL", body.app);
      if (!mcp) throw new Problem("App not found.", 404);
      const now = accessFor(target, mcp);
      run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET can_use = excluded.can_use, can_change = excluded.can_change", mcp.id, target.id, Number(body.can_use ?? now.can_use), Number(body.can_change ?? now.can_change));
      audit(user.id, "access_changed", { person: target.id, app: mcp.name, can_use: body.can_use, can_change: body.can_change });
    }) },
    "/api/company": {
      GET: owner(() => all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").map(showMcp)),
      POST: owner(async (req, user) => {
        const body = await read(req, mcpShape), result = await addMcp(null, body.name, body.url, body.key);
        run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 0)", result.id, user.id);
        audit(user.id, "company_app_added", { name: body.name, url: body.url });
        return result;
      }),
    },
    "/api/company/:id": { DELETE: owner((req, user) => { run("DELETE FROM mcps WHERE id = ? AND owner_id IS NULL", req.params.id); forgetTools(req.params.id); audit(user.id, "company_app_removed", { id: req.params.id }); }) },
    "/api/*": () => Response.json({ error: "Not found" }, { status: 404 }),
  },
  fetch: () => new Response("Not found", { status: 404 }),
});
// Keep every profile on the current settings after an update.
for (const user of all<User>("SELECT * FROM users")) writeProfileConfig(user);
resumeRuns();
startScheduleDelivery();
void keepModelsFresh();
const cleanUp = () => { for (const user of all<User>("SELECT * FROM users")) try { deleteOld(user, PHOTOS, 24 * 3_600_000); } catch (error) { console.error(`old pictures of ${user.profile}: ${(error as Error).message}`); } };
cleanUp();
setInterval(cleanUp, 3_600_000);
console.log(`Koup is running at ${server.url}`);
