import { createHash, randomBytes } from "node:crypto";
import { backTo, copySkill, deleteSkill, editSkill, newSkill, pushSkill, setSkill, shareChoices, shareSkill, skillFile, skillRows, skillView } from "./skills.ts";
import { z } from "zod";
import index from "../web/index.html";
import { type Artifact, addMessage, deleteArtifact, getArtifact, getSaved, listAllArtifacts, listArtifacts, listBotArtifacts, listVersions, mergeSaved, newData, PHOTOS, renameArtifact, serveArtifact, servePicture, setSaved } from "./artifacts.ts";
import { COLOURS, faceOf, freeFace, LENGTHS, setStyle, SHAPES, soulText, styleOf, TONES } from "./behave.ts";
import { artifactPerson, botSoul, botAccess, botChats, botPeople, botsFor, artifactLevel, canEditArtifact, canEditChat, canManageBot, canOpenArtifact, canOpenChat, canShareArtifact, canUseBot, getBot, nameTaken, isStaff, LEVELS, levelOf, sawChat, setBotPerson, type Bot } from "./bots.ts";
import { config, EFFORTS, TOOLS } from "./config.ts";
import { DEFAULT_MODEL, hasModel, keepModelsFresh, loginEnds, models, skillCommands } from "./models.ts";
import { all, audit, newId, one, run, seal, type Chat, type Mcp, type Note, type User } from "./db.ts";
import { deleteOld, saveUpload, serveFile } from "./files.ts";
import { deleteMemory, hermes, HermesError, listMemory, MEMORY_LIMITS, refreshChats, renewSettings, saveMemory, writeProfileConfig } from "./hermes.ts";
import { hangUp, listen, liveRuns, publish, tellEveryone } from "./live.ts";
import { careView, EVERY, setCare, startCare, wake } from "./care.ts";
import { CLIENT_PAGE, clientPage, checkAll, checkSignIn, connect, disconnect, finishSignIn, isWatched } from "./outbound.ts";
import { afterCard } from "./messages.ts";
import { noteChanged, placeWaiting } from "./places.ts";
import { hermesApp, hermesApps, isHermesApp, linkOf, logo } from "./hermes-apps.ts";
import { emailProblem } from "./email.ts";
import { createUser, hashPassword } from "./people.ts";
import { deletePerson } from "./remove.ts";
import { DATA_URL } from "./koup-data.ts";
import { GHL_URL, WINDSOR_URL } from "./windsor-ghl.ts";
import { PRACTICE_URL } from "./practice-meta.ts";
import { TEST_META_URL } from "./test-meta.ts";
import { ACTIONS, forgetAccounts, isMeta, isMetaUrl, LATER, metaAccounts, metaApp, ruleFor, setRule, switchMeta } from "./meta.ts";
import { attach, historyOf, itemsOf, setItem, share, sharedPeople, shareList, tellArtifact } from "./shares.ts";
import { cancelSignIn, chatGptState, startSignIn } from "./chatgpt.ts";
import { applyPower, CORES, defaultPower, MEMORY, saveDefault, serverNow } from "./power.ts";
import { chatGptLimits, forgetLimits, startCounting, tokenUse, uploads } from "./usage.ts";
import { accessFor, answerConfirm, appChoices, appsFor, giveLevel, handleMcp, makeBot, peopleForBots, settleCards } from "./proxy.ts";
import { artifactsFor, chatItems, dropWaiting, forgetWaiting, getChat, getUser, lastRun, mainChat, newChat, openMain, resumeRuns, retryRun, sendOrWait, stopRun, wroteWaiting } from "./runs.ts";
import { canEditGroup, deleteGroup, getGroup, goOn, groupFile, groupRows, myGroup, newGroup, postInGroup, setMembers, stopGroup, viewGroup } from "./groups.ts";
import { otherChats, sideOf, workOf } from "./overview.ts";
import { listJobs, startScheduleDelivery } from "./schedules.ts";
import { computersOf, deleteSaved, deleteSession, disconnectComputer, handleComputer, HELPER, KINDS, newCode, openSession, Refused, sessionsOf, setComputer, watchComputers } from "./computers.ts";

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
  if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status });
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
const NOT_YOU = "You cannot do this.";
const owner = (handler: Handler) => guard((req, user) => {
  if (user.role !== "owner") throw new Problem(NOT_YOU, 403);
  return handler(req, user);
});
/** For the owner and the admins. */
const staff = (handler: Handler) => guard((req, user) => {
  if (!isStaff(user)) throw new Problem(NOT_YOU, 403);
  return handler(req, user);
});
async function read<T>(req: Req, shape: z.ZodType<T>) {
  try { return shape.parse(await req.json()); } catch (error) { if (error instanceof SyntaxError) throw new Problem("Bad request."); throw error; }
}
const myChat = (user: User, id: string) => { const chat = getChat(id); if (!chat || !canOpenChat(user, chat)) throw new Problem("Chat not found.", 404); return chat; };
/** Whose Hermes answers in a chat: the person's own, or the bot's. */
/** The own bot, or a shared one this person manages. */
const myAgent = (req: Request, user: User) => { const id = new URL(req.url).searchParams.get("bot"); return id ? managedBot(user, id) : user; };
const agentOf = (chat: Chat) => getUser(chat.user_id)!;
/** The owner can look at everyone's artifacts, but only the person who has one can delete it. */
const openArtifact = (user: User, id: string) => { const found = getArtifact(id); if (!found || !canOpenArtifact(user, found)) throw new Problem("This artifact was deleted.", 404); return found; };
const myArtifact = (user: User, id: string) => { const found = openArtifact(user, id); if (!canEditArtifact(user, found)) throw new Problem(getBot(found.user_id) ? NOT_YOU : "Only the person who made it can do this.", 403); return found; };
const person = (id: string) => { const found = getUser(id); if (!found || getBot(id)) throw new Problem("Person not found.", 404); return found; };
const myBot = (user: User, id: string) => { const bot = getBot(id); if (!bot || !canUseBot(user, id)) throw new Problem("Bot not found.", 404); return bot; };
/** For changes: only who manages the agent. */
const managedBot = (user: User, id: string) => { const bot = myBot(user, id); if (!canManageBot(user, id)) throw new Problem(NOT_YOU, 403); return bot; };
/** An admin is not told who the owner is: to them the owner is one more admin. */
const roleOf = (user: User, viewer: User) => user.role === "owner" && viewer.role === "owner" ? "owner" : isStaff(user) ? "admin" : "user";
const showUser = (user: User, viewer = user) => ({ face: faceOf(user), id: user.id, name: user.name, email: user.email, role: roleOf(user, viewer), color: user.color, dark: Boolean(user.dark), shade: user.shade, active: Boolean(user.active) });
/** Adds whether this person may rename and delete each artifact. */
const withMine = <T extends { id: string }>(user: User, rows: T[]) => rows.map((row) => { const found = getArtifact(row.id)!; return { ...row, mine: canEditArtifact(user, found), canShare: canShareArtifact(user, found) }; });
/** Typing into an artifact: whoever may change it. */
const typeArtifact = (user: User, id: string) => { const found = openArtifact(user, id); if (artifactLevel(user, found) !== "edit") throw new Problem("You can only read this artifact.", 403); return found; };
const shareArtifact = (user: User, id: string) => { const found = openArtifact(user, id); if (!canShareArtifact(user, found)) throw new Problem("Only the person who made it can share it.", 403); return found; };
const chatList = (user: User) => all<Chat & { pinned: number }>("SELECT *, EXISTS (SELECT 1 FROM pins WHERE pins.user_id = chats.user_id AND item_id = chats.id) AS pinned FROM chats WHERE user_id = ? ORDER BY updated_at DESC", user.id)
  .map((chat) => ({ id: chat.id, pinned: Boolean(chat.pinned), title: chat.title, model: chat.model, effort: chat.effort, unread: Boolean(chat.unread), at: chat.updated_at, busy: liveRuns.has(chat.id) }));
const showMcp = (mcp: Mcp) => ({ id: mcp.id, name: mcp.name, url: mcp.url === PRACTICE_URL || mcp.url === TEST_META_URL ? "Practice data inside Koup" : mcp.url === DATA_URL ? "Koup's own data, read-only" : mcp.url === WINDSOR_URL ? "Live ad numbers, read-only" : mcp.url === GHL_URL ? "Live leads, talks and bookings of all clients, read-only" : mcp.url, status: mcp.status, practice: mcp.url === PRACTICE_URL, meta: isMeta(mcp) });

const modelShape = z.string().max(100).refine(hasModel, "This model is not available any more. Choose another one.");
const effortShape = z.enum(EFFORTS);
const password = z.string().min(8, "Use at least 8 characters for the password.").max(200);
const cpuShape = z.number().min(0.5, "Use at least half a CPU.").max(CORES, `This server has ${CORES} CPU.`), ramShape = z.number().min(0.5, "Use at least 0.5 GB.").max(MEMORY, `This server has ${MEMORY} GB of RAM.`);
/** Saves the limits for terminals that start later and gives them to those that run now. */
async function newPower(people: User[]) {
  for (const one of people) writeProfileConfig(one);
  const failed = (await Promise.allSettled(people.map(applyPower))).filter((one) => one.status === "rejected");
  for (const one of failed) console.error(`new limit: ${one.reason}`);
  if (failed.length) throw new Problem("Saved, but some terminals that run now keep the old limit until they start again.", 502);
}
const attempts = new Map<string, { count: number; until: number }>();
/** The address of the person. The front door writes it into the last part of this header, and nobody else can reach Koup on a server. */
const cameFrom = (req: Req) => req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || server.requestIP(req)?.address || "somewhere";
const wrongHash = await hashPassword(randomBytes(16).toString("hex"));

async function login(req: Req) {
  try {
    checkOrigin(req);
    const body = await read(req, z.object({ email: z.string().max(200), password: z.string().max(200) }));
    const key = body.email.trim().toLowerCase(), place = `from ${cameFrom(req)}`;
    // Few tries for one email from one place, more for a whole office behind one address, and a high number for one email from everywhere, so a stranger cannot easily lock someone out.
    const counts = [[`${key} ${place}`, 8], [place, 50], [key, 100]] as const;
    if (counts.some(([name, most]) => { const old = attempts.get(name); return old && old.until > Date.now() && old.count >= most; })) throw new Problem("Too many tries. Wait 10 minutes.", 429);
    const user = one<User>("SELECT * FROM users WHERE email = ? AND active = 1 AND id NOT IN (SELECT user_id FROM bots)", key);
    const right = await Bun.password.verify(body.password, user?.password_hash ?? wrongHash);
    if (!user || !right) {
      if (attempts.size > 5000) attempts.clear();
      for (const [name] of counts) { const old = attempts.get(name); attempts.set(name, { count: (old && old.until > Date.now() ? old.count : 0) + 1, until: Date.now() + 600_000 }); }
      throw new Problem("That email or password is not right.", 401);
    }
    attempts.delete(`${key} ${place}`); attempts.delete(key);
    const token = randomBytes(32).toString("base64url"), days = 14 * 86_400;
    run("DELETE FROM logins WHERE expires_at < ?", Date.now());
    run("INSERT INTO logins (token_hash, user_id, expires_at) VALUES (?, ?, ?)", hash(token), user.id, Date.now() + days * 1000);
    req.cookies.set("koup_login", token, { httpOnly: true, sameSite: "lax", path: "/", maxAge: days, secure: config.publicUrl.startsWith("https:") });
    return json(showUser(user));
  } catch (error) { return failed(error); }
}

/** Changes when the screens change, so a tab that is still open from before can load the new ones. */
const LOOK = await (async () => { const folder = new URL("../web/", import.meta.url).pathname; let text = ""; for (const file of [...new Bun.Glob("*").scanSync(folder)].sort()) text += await Bun.file(folder + file).text(); return Bun.hash(text).toString(36); })();
/** Changes with every start, so a tab can see that another Koup answers now. */
const BOOT = newId();
function events(req: Req, user: User) {
  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream({
    start(controller) {
      const send = (text: string) => { try { controller.enqueue(encoder.encode(text)); } catch { stop(); } };
      const end = () => { stop(); try { controller.close(); } catch { /* already closed */ } };
      const unlisten = listen(user.id, (event) => send(`data: ${JSON.stringify(event)}\n\n`), hash(req.cookies.get("koup_login")!), end);
      const timer = setInterval(() => send('data: {"type":"ping"}\n\n'), 20_000);
      stop = () => { unlisten(); clearInterval(timer); };
      req.signal.addEventListener("abort", end);
      send(`data: ${JSON.stringify({ type: "hello", look: LOOK, boot: BOOT })}\n\n`);
    },
    cancel() { stop(); },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform" } });
}

const messageShape = z.object({
  text: z.string().trim().max(100_000), files: z.array(z.string().startsWith("/workspace/uploads/").max(300).regex(/^[^\n]*$/)).max(10).default([]),
  model: modelShape, effort: effortShape, bot: z.string().max(100).optional(), about: z.string().max(100).optional(), /** Goes to the one chat of this person with the agent. */ main: z.boolean().default(false),
}).refine((body) => body.text || body.files.length, "Write a message first.");

const groupShape = z.object({ name: z.string().trim().min(1, "Give the group a name.").max(60), people: z.array(z.string().max(100)).max(200), bots: z.array(z.string().max(100)).max(50) });

/** The chat and the message are saved before Hermes is asked, so a busy Hermes cannot lose them. */
async function send(req: Req, user: User) {
  const body = await read(req, messageShape);
  let chat = req.params.id ? myChat(user, req.params.id) : null;
  const agent = chat ? agentOf(chat) : body.bot ? myBot(user, body.bot) : user, withBot = agent.id !== user.id;
  if (chat?.group_id) { postInGroup(getGroup(chat.group_id)!, user, body.text, body.files, agent); return { id: chat.id, group: chat.group_id }; }
  if (!agent.active) throw new Problem(`${agent.name} is turned off.`);
  chat ??= body.main ? openMain(agent, user, body.text || "Files", body.model, body.effort) : newChat(agent, body.text || "Files", body.model, body.effort, withBot ? user.id : null);
  run("UPDATE chats SET model = ?, effort = ? WHERE id = ?", body.model, body.effort, chat.id);
  const about = body.about ? openArtifact(user, body.about) : null;
  if (about && artifactLevel(agent, about)) attach(chat.id, about.id);
  sendOrWait(agent, getChat(chat.id)!, body.text || "Please look at the attached files.", body.files, about && artifactLevel(agent, about) ? [aboutNote(agent, about)] : [], withBot ? user : undefined);
  return { id: chat.id };
}
/** What an agent is told when a chat starts from an artifact. */
const aboutNote = (agent: User, found: Artifact, item = "") => `This is about the artifact "${found.title}" (id ${found.id}), which the person has open. Read it with the tool artifact, action read, before you answer. ${artifactLevel(agent, found) === "edit" ? "You can change it with action edit." : "You can read it but not change it."}`
  + (item ? ` The person clicked the suggestion "${item}". Prepare exactly that change now with use_app, and give "${item}" as suggestion. Koup shows the person a card with the details, and nothing happens before their yes. If something is missing or no longer right, say so instead.` : "");

/** The chats this person has with an artifact: where it was made, changed or talked about. Their own chats come first, then private ones with an agent, then shared task chats, each with the newest on top. */
const chatsWith = (user: User, found: Artifact) => all<Chat>("SELECT * FROM chats WHERE id = ?1 OR id IN (SELECT chat_id FROM artifact_versions WHERE artifact_id = ?2) OR id IN (SELECT chat_id FROM chat_artifacts WHERE artifact_id = ?2) ORDER BY updated_at DESC", found.chat_id ?? "", found.id)
  .filter((chat) => canOpenChat(user, chat) && artifactLevel(agentOf(chat), found)).sort((a, b) => rank(user, a) - rank(user, b));
const rank = (user: User, chat: Chat) => chat.user_id === user.id ? 0 : chat.person_id ? 1 : 2;
/**
 * Where a button inside an artifact sends its message: the chat that is open beside it, else the chat the artifact was changed in last.
 * Someone it was only shared with has a chat of their own for it, with their own agent.
 */
function chatFor(user: User, found: Artifact, openId: string | undefined) {
  const usable = (chat: Chat | null) => chat && canOpenChat(user, chat) && artifactLevel(agentOf(chat), found) ? chat : null;
  const beside = openId ? usable(getChat(openId)) : null;
  if (beside) return beside;
  if (!canEditArtifact(user, found)) return chatsWith(user, found).find((chat) => chat.user_id === user.id) ?? newChat(user, found.title, DEFAULT_MODEL, "medium");
  for (const id of [one<{ chat_id: string | null }>("SELECT chat_id FROM artifact_versions WHERE artifact_id = ? AND by_id = ? ORDER BY version DESC LIMIT 1", found.id, found.user_id)?.chat_id, found.chat_id]) { const chat = id ? usable(getChat(id)) : null; if (chat) return chat; }
  const chat = newChat(getUser(found.user_id)!, found.title, DEFAULT_MODEL, "medium", artifactPerson(found));
  run("UPDATE artifacts SET chat_id = ? WHERE id = ?", chat.id, found.id);
  return chat;
}
/** "ask" starts the agent, "tell" waits for the person's next message. */
async function fromArtifact(req: Req, user: User) {
  const found = openArtifact(user, req.params.id);
  if (!artifactLevel(user, found)) throw new Problem("Only the person who made it can do this.", 403);
  const body = await read(req, z.object({ kind: z.enum(["ask", "tell"]), text: z.string().trim().min(1).max(4000), data: z.json().optional(), chat: z.string().max(100).optional() }));
  if (JSON.stringify(body.data ?? null).length > 50_000) throw new Problem("This is too much to send from an artifact.");
  const said = (body.data as { suggestion?: unknown } | null | undefined)?.suggestion, item = body.kind === "ask" && typeof said === "string" ? said.slice(0, 100) : "";
  const chat = chatFor(user, found, body.chat), agent = agentOf(chat);
  if (!agent.active) throw new Problem(`${agent.name} is turned off.`);
  if (item || agent.id !== found.user_id) attach(chat.id, found.id, item);
  if (item) setItem(found.id, item, "progress", user.name, body.text, chat.id);
  addMessage(user, chat.id, found.id, body.kind, body.text, body.data);
  const about = item || agent.id !== found.user_id || chat.group_id ? [aboutNote(agent, found, item)] : [];
  if (body.kind === "ask" && chat.group_id) postInGroup(getGroup(chat.group_id)!, user, body.text, [], agent, about);
  else if (body.kind === "ask") sendOrWait(agent, chat, body.text, [], about, agent.id !== user.id ? user : undefined);
  else publish(agent.id, { type: "chats" });
  return { chatId: chat.id, bot: getBot(agent.id)?.id ?? null, group: chat.group_id };
}

/** The one app that a person may change: their own, one of a bot they manage, or for the owner one of the company. */
function appToChange(user: User, id: string) {
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", id);
  if (!mcp || (mcp.owner_id !== user.id && !(mcp.owner_id === null ? user.role === "owner" : getBot(mcp.owner_id) && canManageBot(user, mcp.owner_id)))) throw new Problem("App not found.", 404);
  return mcp;
}
/** Signs out and removes an app. */
async function dropApp(id: string, ownerId: string | null) {
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ? AND owner_id IS ?", id, ownerId);
  if (!mcp) throw new Problem("App not found.", 404);
  try { await disconnect(mcp); } catch (error) { console.error(`sign-out of ${mcp.name}: ${(error as Error).message}`); throw new Problem(`Koup could not sign out of ${mcp.name} right now. Try again in a minute.`, 502); }
  run("DELETE FROM mcps WHERE id = ?", id);
}

/** Adds an app and connects it. If it needs a sign-in, the person gets that app's own sign-in page. */
async function addMcp(ownerId: string | null, name: string, url: string, key: string | undefined, uploads = 0) {
  let link: URL;
  try { link = new URL(url); } catch { throw new Problem("That link does not look right."); }
  const listed = isHermesApp({ url }) ? await hermesApp(url).catch(() => undefined) : undefined;
  if (listed) { name = listed.name; key = undefined; }
  else if (!["https:", "http:"].includes(link.protocol) || link.username || link.password) throw new Problem("The link must start with https://");
  if (isMetaUrl(link.href) && ownerId) throw new Problem("Meta can only be added once, for the whole company.");
  if (isMetaUrl(link.href) && metaApp()) throw new Problem("Meta is already connected. Remove it first to use another token.");
  if (one("SELECT 1 AS found FROM mcps WHERE name = ? COLLATE NOCASE AND (owner_id IS NULL OR owner_id = ?)", name, ownerId) || (ownerId && getBot(ownerId) && appsFor(getBot(ownerId)!).some((mcp) => mcp.name.toLowerCase() === name.toLowerCase()))) throw new Problem("You already have an app with that name.");
  const id = newId(), header = key?.trim() ? (/^\S+ \S/.test(key.trim()) ? key.trim() : `Bearer ${key.trim()}`) : undefined;
  run("INSERT INTO mcps (id, owner_id, name, url, uploads, secret, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'error', ?)", id, ownerId, name, link.href, uploads, seal(header ? { header } : {}), Date.now());
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", id)!;
  // Meta starts switched off for everyone.
  if (isMeta(mcp)) run("UPDATE mcps SET off = 1 WHERE id = ?", id);
  try { return { id, ...await connect(mcp) }; }
  catch (error) { run("DELETE FROM mcps WHERE id = ?", id); throw new Problem(`Could not connect: ${(error as Error).message.slice(0, 200)}`); }
}
const mcpShape = z.object({ name: z.string().trim().min(1, "Add a name.").max(60), url: z.string().trim().min(1, "Paste the link.").max(2000), key: z.string().max(5000).optional() });

async function noteAnswer(req: Req, user: User) {
  const note = one<Note>("SELECT * FROM notes WHERE id = ?", req.params.id), chat = note && getChat(note.chat_id);
  if (!note || !chat || !canOpenChat(user, chat)) throw new Problem("This card is gone.", 404);
  const agent = agentOf(chat), bot = getBot(agent.id);
  const body = await read(req, z.object({ yes: z.boolean(), key: z.string().max(5000).optional() }));
  // The lists say which bot waits for a yes, so they are loaded again too.
  try { const result = await answerCard(note, agent, bot, body, user); if (JSON.parse(note.data).status === "waiting") afterCard(note.id); return result; } finally { noteChanged(note.id); publish(agent.id, { type: "chats" }); publish(user.id, { type: "chats" }); }
}
async function answerCard(note: Note, agent: User, bot: Bot | null, body: { yes: boolean; key?: string }, user: User) {
  if (note.kind === "confirm") { await answerConfirm(agent, note, body.yes, user); return; }
  if (note.kind === "new_bot") return answerNewBot(user, note, body.yes);
  if (note.kind !== "add_app") throw new Problem("This card has no buttons.");
  if (bot && !canManageBot(user, bot.id)) throw new Problem("Only an admin who manages this bot can add apps to it.", 403);
  const data = JSON.parse(note.data);
  if (data.status !== "waiting") return;
  const save = (patch: object, agentText: string | null) => run("UPDATE notes SET data = ?, agent_text = ? WHERE id = ?", JSON.stringify({ ...data, ...patch }), agentText, note.id);
  if (!body.yes) { save({ status: "declined" }, `The person chose not to add ${data.name}.`); return; }
  const result = await addMcp(agent.id, data.name, data.url, body.key);
  audit(user.id, "app_added", { name: data.name, url: data.url, ...(bot ? { bot: bot.name } : {}) });
  save({ status: result.status === "connected" ? "done" : "sign_in", mcpId: result.id }, `${data.name} was added to ${bot ? "your" : "this person's"} apps.${result.status === "connected" ? " It is ready to use." : " They still have to finish signing in."}`);
  return result;
}

/** The yes or no to a bot their own agent prepared. */
async function answerNewBot(user: User, note: Note, yes: boolean) {
  if (!isStaff(user)) throw new Problem("Only an admin can add bots.", 403);
  const data = JSON.parse(note.data);
  const save = (patch: object, agentText: string | null = null) => {
    run("UPDATE notes SET data = ?, agent_text = ?, told_agent = 0 WHERE id = ?", JSON.stringify({ ...data, ...patch }), agentText, note.id);
    publish(user.id, { type: "chat", chatId: note.chat_id });
  };
  // Only the first click gets past this line.
  if (!run("UPDATE notes SET data = json_set(data, '$.status', 'working') WHERE id = ? AND json_extract(data, '$.status') = 'waiting'", note.id).changes) return;
  if (!yes) return save({ status: "declined" }, `The person said no to the bot "${data.name}". It was not made.`);
  try {
    const bot = await makeBot(user, { face: data.face, name: data.name, job: data.job, apps: data.apps, people: data.people.map((item: { id: string }) => item.id), first: data.first });
    save({ status: "done", botId: bot.id }, `The person said yes. The bot "${bot.name}" exists now.${data.first ? " It got its first message and is working on it." : ""}`);
  } catch (error) { save({ status: "waiting" }); throw error; }
}

const showApp = (bot: Bot, mcp: Mcp) => ({ ...showMcp(mcp), level: levelOf(botAccess(bot.id, mcp)), own: mcp.owner_id === bot.id, lent: Boolean(mcp.owner_id) && mcp.owner_id !== bot.id });
/** The newest chat in which a card waits for a yes from this person. */
const waitingChat = (user: User, bot: Bot) => one<{ chat_id: string }>(`SELECT COALESCE((SELECT main_chats.chat_id FROM main_chats JOIN note_places USING (chat_id) WHERE note_id = notes.id AND agent_id = chats.user_id AND main_chats.person_id = chats.person_id), notes.chat_id) AS chat_id FROM notes JOIN chats ON chats.id = notes.chat_id WHERE chats.user_id = ? AND group_id IS NULL AND (person_id IS NULL OR person_id = ?)
  AND (kind = 'confirm' OR (kind = 'add_app' AND ? = 1)) AND json_extract(data, '$.status') = 'waiting' ORDER BY notes.created_at DESC`, bot.id, user.id, Number(canManageBot(user, bot.id)))?.chat_id ?? null;
const stateOf = (bot: Bot, waiting: string | null) => !bot.active ? "off" : waiting ? "need" : [...liveRuns.values()].some((live) => live.userId === bot.id) ? "work" : "idle";
const unseen = (user: User, bot: Bot) => botChats(user, bot.id).some((chat) => chat.unread && chat.updated_at > chat.seen && !liveRuns.has(chat.id));
const botRow = (user: User, bot: Bot, waiting = waitingChat(user, bot)) => ({ face: faceOf(bot), state: stateOf(bot, waiting), waiting, id: bot.id, name: bot.name, label: bot.label, job: bot.job, on: Boolean(bot.active), unread: unseen(user, bot), tasks: one<{ count: number }>("SELECT COUNT(*) AS count FROM chats WHERE user_id = ? AND person_id IS NULL AND group_id IS NULL", bot.id)!.count });
const botView = (user: User, bot: Bot) => ({
  ...botRow(user, bot),
  chats: botChats(user, bot.id).map((chat) => ({ id: chat.id, title: chat.title, task: chat.person_id === null, unread: Boolean(chat.unread && chat.updated_at > chat.seen), at: chat.updated_at, busy: liveRuns.has(chat.id), canDelete: canEditChat(user, chat) })),
  manage: canManageBot(user, bot.id),
  apps: canManageBot(user, bot.id) ? appChoices(user, bot.id).map(({ mcp, levels }) => ({ ...showApp(bot, mcp), levels })) : appsFor(bot).map((mcp) => showApp(bot, mcp)),
  ...(!canManageBot(user, bot.id) ? {} : { people: peopleForBots(user, bot.id).map((item) => ({ id: item.id, name: item.name, on: botPeople(bot.id).includes(item.id) })) }),
  ...(user.role !== "owner" ? {} : {
    others: all<Chat & { person: string | null }>("SELECT chats.*, users.name AS person FROM chats LEFT JOIN users ON users.id = chats.person_id WHERE user_id = ? AND person_id IS NOT NULL AND person_id <> ? ORDER BY updated_at DESC", bot.id, user.id).map((chat) => ({ id: chat.id, title: chat.title, person: chat.person ?? "", at: chat.updated_at })),
  }),
});
const faceShape = z.string().regex(new RegExp(`^(${SHAPES.join("|")})-[0-${COLOURS - 1}]$`), "Choose a look.");
const botShape = z.object({ face: faceShape.optional(), name: z.string().trim().min(1, "Give the agent a name.").max(60), job: z.string().trim().min(1, "Write what the agent does.").max(20_000), label: z.string().trim().max(40).optional() });
const levelShape = z.enum(LEVELS);
/** People and bots write to each other by name, so a bot has a name of its own. */
const freeName = (name: string, not = "") => { const taken = nameTaken(name, not); if (taken) throw new Problem(taken); };
/** Stops what someone's Hermes is doing now and pauses their schedules. */
async function quiet(target: User) {
  for (const live of liveRuns.values()) if (live.userId === target.id) await stopRun(target, live.chatId).catch(() => {});
  const paused = new Set<string>(JSON.parse(getUser(target.id)!.paused ?? "[]"));
  for (const job of await listJobs(target)) if (job.on) { await hermes(target, `/api/jobs/${job.id}/pause`, { method: "POST", body: "{}" }); paused.add(job.id); run("UPDATE users SET paused = ? WHERE id = ?", JSON.stringify([...paused]), target.id); }
}
/** Starts exactly the schedules again that were paused by turning this account off. */
async function awake(target: User) {
  for (const id of JSON.parse(getUser(target.id)!.paused ?? "[]") as string[])
    try { await hermes(target, `/api/jobs/${id}/resume`, { method: "POST", body: "{}" }); } catch (error) { if (!(error instanceof HermesError && error.status === 404)) throw error; }
  run("UPDATE users SET paused = NULL WHERE id = ?", target.id);
}

/** A chat can show an artifact a bot made in someone else's private chat. That one is left out. */
const seenArtifacts = (user: User, agent: User, chatId: string, items: Awaited<ReturnType<typeof chatItems>>) => {
  const found = artifactsFor(agent, chatId, items);
  return { ...found, artifacts: withMine(user, agent.id === user.id ? found.artifacts : found.artifacts.filter((item) => canOpenArtifact(user, getArtifact(item.id)!))) };
};
const ownChat = (user: User, id: string) => { const chat = myChat(user, id); if (!canEditChat(user, chat)) throw new Problem(NOT_YOU, 403); return chat; };

const ORDER = ["owner", "admin", "user"];
const personView = (target: User) => ({
  ...showUser(target), profile: target.profile, chats: chatList(target), memory: listMemory(target),
  tools: builtIn(target),
  apps: all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").map((mcp) => ({ ...showMcp(mcp), ...accessFor(target, mcp) })),
  ownApps: all<Mcp>("SELECT * FROM mcps WHERE owner_id = ? ORDER BY name", target.id).map(showMcp),
});

const jobFor = async (target: User, id: string) => { if (!(await listJobs(target)).some((job) => job.id === id)) throw new Problem("Schedule not found.", 404); return id; };
const changeJob = async (req: Req, target: User) => {
  const id = await jobFor(target, req.params.job);
  if (req.method === "DELETE") await hermes(target, `/api/jobs/${id}`, { method: "DELETE" });
  else await hermes(target, `/api/jobs/${id}/${(await read(req, z.object({ on: z.boolean() }))).on ? "resume" : "pause"}`, { method: "POST", body: "{}" });
};
const askedAgent = (req: Req, user: User): User => { const id = new URL(req.url).searchParams.get("bot"); return id ? myBot(user, id) : user; };
const memoryShape = z.object({ kind: z.enum(["memory", "user"]), text: z.string() });
const memoryText = z.string().transform((text) => text.replaceAll("§", "").replace(/\s+/g, " ").trim()).refine(Boolean, "Write something first.");
const styleShape = z.object({ tone: z.enum(Object.keys(TONES) as [keyof typeof TONES]).nullable(), length: z.enum(Object.keys(LENGTHS) as [keyof typeof LENGTHS]).nullable(), rules: z.array(z.string().trim().min(1).max(1000)).max(100), asks: z.array(z.string().trim().min(1).max(1000)).max(100).default([]), text: z.string().trim().min(1, "Write something first.").max(20_000).nullable() });
/** What an agent knows: a person's own one, or one they manage. */
const memoryRoutes = (whose: (req: Req, user: User) => User) => ({
  GET: guard((req, user) => ({ entries: listMemory(whose(req, user)), limits: MEMORY_LIMITS })),
  PUT: guard(async (req, user) => {
    const agent = whose(req, user), body = await read(req, memoryShape.extend({ text: memoryText, old: z.string().optional() })), problem = saveMemory(agent, body.kind, body.text, body.old);
    if (problem) throw new Problem(problem);
    refreshChats(agent);
    if (agent.id !== user.id) audit(user.id, "memory_changed", { bot: agent.id });
  }),
  DELETE: guard(async (req, user) => { const agent = whose(req, user), body = await read(req, memoryShape); deleteMemory(agent, body.kind, body.text); refreshChats(agent); if (agent.id !== user.id) audit(user.id, "memory_deleted", { bot: agent.id }); }),
});
/** Lists the tools built into Hermes and whether this person has them. */
const builtIn = (user: User) => TOOLS.map((tool) => ({ id: tool.id, label: tool.label, on: !one("SELECT 1 AS found FROM tools_off WHERE user_id = ? AND tool = ?", user.id, tool.id) }));

const skillBody = z.object({ description: z.string().trim().min(1, "Say in one line what it is for.").max(1024), body: z.string().trim().min(1, "Write something first.").max(100_000) });
/** Tells Hermes about changed skills. It also counts in chats that are already open. */
const tellSkills = (people: User[]) => { for (const target of people) { writeProfileConfig(target); refreshChats(target); } };

const server = Bun.serve({
  hostname: config.host, port: config.port, idleTimeout: 0, maxRequestBodySize: config.maxUploadBytes + 1024 * 1024, development: process.env.NODE_ENV !== "production",
  routes: {
    "/": index, "/chat/:id": index, "/schedules": index, "/artifacts": index, "/bots": index, "/bots/*": index, "/agents": index, "/agents/*": index, "/groups/*": index, "/sessions": index, "/sessions/*": index, "/analytics": index, "/analytics/*": index, "/settings": index, "/settings/*": index,
    "/mcp": handleMcp,
    "/api/login": { POST: login },
    "/api/logout": { POST: guard((req, user) => { const login = hash(req.cookies.get("koup_login")!); run("DELETE FROM logins WHERE token_hash = ?", login); hangUp(user.id, { only: login }); req.cookies.delete("koup_login"); }) },
    // Says only that Koup runs. The updating screen and the server in front of Koup ask this.
    "/api/health": { GET: () => json({ ok: true, boot: BOOT }) },
    "/api/me": {
      GET: guard((_req, user) => ({ ...showUser(user), models: models(), defaultModel: DEFAULT_MODEL, tools: TOOLS.map(({ id, label }) => ({ id, label })), ...(user.role === "owner" ? { loginEnds: loginEnds() } : {}) })),
      PATCH: guard(async (req, user) => {
        const body = await read(req, z.object({ color: z.enum(["green", "blue", "plum", "orange", "mono"]), dark: z.boolean(), shade: z.enum(["grey", "charcoal", "black"]), face: faceShape }).partial());
        run("UPDATE users SET color = ?, dark = ?, shade = ?, face = ? WHERE id = ?", body.color ?? user.color, Number(body.dark ?? user.dark), body.shade ?? user.shade, body.face ?? user.face, user.id);
      }),
    },
    "/api/password": { POST: guard(async (req, user) => {
      const body = await read(req, z.object({ current: z.string(), next: password }));
      if (!await Bun.password.verify(body.current, user.password_hash)) throw new Problem("Your current password is not right.");
      run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(body.next), user.id);
      run("DELETE FROM logins WHERE user_id = ? AND token_hash <> ?", user.id, hash(req.cookies.get("koup_login")!));
      hangUp(user.id, { but: hash(req.cookies.get("koup_login")!) });
    }) },
    "/api/events": { GET: guard(events) },
    // Claude Code and Codex on someone's own computer. The first two are for the helper there.
    "/connect/koup-helper.mjs": () => new Response(Bun.file(HELPER), { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-store" } }),
    "/api/computer/:what": { POST: (req) => handleComputer(req, req.params.what) },
    "/api/computers": {
      GET: guard((_req, user) => computersOf(user)),
      POST: guard(async (req, user) => { const body = await read(req, z.object({ kind: z.enum(KINDS), old: z.boolean() })); return newCode(user, body.kind, body.old); }),
    },
    "/api/computers/:id": { PATCH: guard(async (req, user) => setComputer(user, req.params.id, await read(req, z.object({ save: z.boolean().optional(), old: z.literal(true).optional() })))) },
    "/api/computers/:id/saved": { DELETE: guard((req, user) => deleteSaved(user, req.params.id)) },
    "/api/computers/:id/:kind": { DELETE: guard((req, user) => disconnectComputer(user, req.params.id, z.enum(KINDS).parse(req.params.kind))) },
    "/api/sessions": { GET: guard((req, user) => { const query = new URL(req.url).searchParams; return sessionsOf(user, { find: (query.get("find") ?? "").slice(0, 100), many: Math.min(1000, Math.max(1, Number(query.get("many")) || 60)) }); }) },
    "/api/sessions/:id": {
      GET: guard((req, user) => { const query = new URL(req.url).searchParams, number = (name: string) => query.has(name) ? Math.max(0, Math.floor(Number(query.get(name)) || 0)) : undefined; return openSession(user, req.params.id, { after: number("after"), before: number("before") }); }),
      DELETE: guard((req, user) => deleteSession(user, req.params.id)),
    },
    "/api/chats": { GET: guard((_req, user) => chatList(user)), POST: guard(send) },
    "/api/chats/:id": {
      GET: guard(async (req, user) => {
        const chat = myChat(user, req.params.id), agent = agentOf(chat), bot = getBot(agent.id);
        if (bot) sawChat(user, chat.id); else run("UPDATE chats SET unread = 0 WHERE id = ?", chat.id);
        // Read after the history, so an answer that finished meanwhile is not shown twice.
        const items = await chatItems(agent, chat.id), live = liveRuns.get(chat.id), ended = lastRun(chat.id), last = ended && { status: ended.status, error: ended.error, unsent: ended.unsent };
        return { id: chat.id, group: chat.group_id, title: chat.title, mine: canEditChat(user, chat), model: chat.model, effort: chat.effort, items, ...seenArtifacts(user, agent, chat.id, items), bot: bot && { id: bot.id, name: bot.name, face: faceOf(bot), on: Boolean(bot.active), task: chat.person_id === null }, live: live ? { text: live.text, steps: live.steps, state: live.state } : null, last };
      }),
      PATCH: guard(async (req, user) => { const chat = ownChat(user, req.params.id); run("UPDATE chats SET title = ? WHERE id = ?", (await read(req, z.object({ title: z.string().trim().min(1).max(60) }))).title, chat.id); publish(chat.user_id, { type: "chats" }); }),
      DELETE: guard(async (req, user) => {
        const chat = ownChat(user, req.params.id);
        if (liveRuns.has(chat.id)) throw new Problem("Stop the answer first.", 409);
        dropWaiting(chat.id);
        try { await hermes(agentOf(chat), `/api/sessions/${chat.id}`, { method: "DELETE" }); } catch (error) { if (!(error instanceof HermesError && error.status === 404)) throw error; }
        run("UPDATE schedules SET chat_id = NULL WHERE chat_id = ?", chat.id);
        // What a bot made in a private chat stays private after the chat is gone.
        if (chat.person_id) run("UPDATE artifacts SET person_id = ? WHERE chat_id = ?", chat.person_id, chat.id);
        run("DELETE FROM chats WHERE id = ?", chat.id); run("DELETE FROM pins WHERE item_id = ?", chat.id);
        audit(user.id, "chat_deleted", { title: chat.title });
      }),
    },
    "/api/chats/:id/messages": { POST: guard(send) },
    "/api/chats/:id/waiting/:message": { DELETE: guard((req, user) => { const chat = myChat(user, req.params.id); if (!canEditChat(user, chat) && !wroteWaiting(user, chat.id, req.params.message)) throw new Problem(NOT_YOU, 403); forgetWaiting(agentOf(chat), chat.id, req.params.message); }) },
    // The one chat with an agent, and the other ones it has with this person. Without "bot" it is their own agent.
    "/api/main": {
      GET: guard((req, user) => { const agent = askedAgent(req, user); return { id: mainChat(agent.id, user.id)?.id ?? null, others: otherChats(user, agent) }; }),
      // Starting over keeps the old chat under Other chats.
      DELETE: guard((req, user) => {
        const agent = askedAgent(req, user), chat = mainChat(agent.id, user.id);
        if (chat && liveRuns.has(chat.id)) throw new Problem("Stop the answer first.", 409);
        run("UPDATE main_chats SET fresh = 1 WHERE agent_id = ? AND person_id = ?", agent.id, user.id);
        publish(agent.id, { type: "chats" });
      }),
    },
    "/api/side": { GET: guard((_req, user) => ({ ...sideOf(user, botsFor(user).map((bot) => botRow(user, bot))), groups: groupRows(user) })) },
    // Several people and shared bots in one chat.
    "/api/groups": { POST: guard(async (req, user) => { const body = await read(req, groupShape); return { id: newGroup(user, body.name, body.people, body.bots) }; }) },
    // Who can be in a group. A bot fits only with people it is shared with.
    "/api/group-choices": { GET: guard((_req, user) => ({
      people: all<User>("SELECT * FROM users WHERE active = 1 AND id NOT IN (SELECT user_id FROM bots) ORDER BY name").map((item) => ({ id: item.id, name: item.name })),
      bots: botsFor(user).map((bot) => ({ id: bot.id, name: bot.name, label: bot.label, face: faceOf(bot), people: all<User>("SELECT * FROM users WHERE active = 1").filter((item) => !getBot(item.id) && canUseBot(item, bot.id)).map((item) => item.id) })),
    })) },
    "/api/groups/:id": {
      GET: guard((req, user) => {
        const { refs, ...view } = viewGroup(user, myGroup(user, req.params.id)), rows = listAllArtifacts(user), known = new Set(rows.map((row) => row.id));
        const more = refs.filter((id) => !known.has(id)).flatMap((id) => { const found = getArtifact(id); return found && artifactLevel(user, found) ? listArtifacts(getUser(found.user_id)!).filter((row) => row.id === id) : []; });
        return { ...view, artifacts: withMine(user, [...rows.filter((row) => refs.includes(row.id)), ...more]) };
      }),
      PATCH: guard(async (req, user) => {
        const group = myGroup(user, req.params.id), body = await read(req, groupShape);
        if (!canEditGroup(user, group)) throw new Problem(NOT_YOU, 403);
        if (!body.people.length) throw new Problem("A group needs at least one person.");
        setMembers(user, group, [...new Set(body.people)], [...new Set(body.bots)]);
        run("UPDATE groups SET name = ? WHERE id = ?", body.name, group.id);
        audit(user.id, "group_changed", { id: group.id, ...body });
      }),
      DELETE: guard(async (req, user) => {
        const group = myGroup(user, req.params.id);
        if (!canEditGroup(user, group)) throw new Problem(NOT_YOU, 403);
        await deleteGroup(group); audit(user.id, "group_deleted", { id: group.id, name: group.name });
      }),
    },
    "/api/groups/:id/messages": { POST: guard(async (req, user) => { const group = myGroup(user, req.params.id), body = await read(req, messageShape); return postInGroup(group, user, body.text, body.files); }) },
    "/api/groups/:id/go-on": { POST: guard((req, user) => goOn(myGroup(user, req.params.id), user)) },
    "/api/groups/:id/stop": { POST: guard((req, user) => stopGroup(myGroup(user, req.params.id))) },
    "/api/groups/:id/leave": { POST: guard(async (req, user) => {
      const group = myGroup(user, req.params.id), { members } = viewGroup(user, group), people = members.filter((item) => !item.bot && item.id !== user.id).map((item) => item.id);
      if (people.length) setMembers(user, group, people, members.filter((item) => item.bot).map((item) => item.id)); else await deleteGroup(group);
    }) },
    "/api/work": { GET: guard((req, user) => workOf(user, askedAgent(req, user))) },
    // How often a bot looks after its job by itself. POST does it now.
    "/api/care": {
      GET: guard((req, user) => careView(myAgent(req, user))),
      PUT: guard(async (req, user) => { const agent = myAgent(req, user), { every } = await read(req, z.object({ every: z.literal(EVERY) })); setCare(agent, every); audit(user.id, "check_ins_changed", { of: agent.id, every }); publish(agent.id, { type: "chats" }); return careView(agent); }),
      POST: guard((req, user) => { const agent = myAgent(req, user); if (!agent.active) throw new Problem(`${agent.name} is turned off.`); if (!wake(agent)) throw new Problem("It is already checking in.", 409); }),
    },
    "/api/chats/:id/retry": { POST: guard((req, user) => { const chat = myChat(user, req.params.id), agent = agentOf(chat); if (!agent.active) throw new Problem(`${agent.name} is turned off.`); retryRun(agent, chat.id); }) },
    "/api/chats/:id/stop": { POST: guard((req, user) => { const chat = myChat(user, req.params.id); return stopRun(agentOf(chat), chat.id); }) },
    "/api/notes/:id": { POST: guard(noteAnswer) },
    "/api/files": {
      GET: guard((req, user) => {
        const query = new URL(req.url).searchParams, target = query.get("person"), group = query.get("group");
        if (group) { const by = groupFile(myGroup(user, group), target ?? "", query.get("path") ?? ""); if (!by) throw new Problem("File not found.", 404); return serveFile(by, query.get("path")!, req.headers.get("range")); }
        const bot = target ? getBot(target) : null;
        if (target && !bot && user.role !== "owner") throw new Problem(NOT_YOU, 403);
        return serveFile(bot ? myBot(user, bot.id) : target ? person(target) : user, query.get("path") ?? "", req.headers.get("range"));
      }),
      POST: guard(async (req, user) => {
        const file = (await req.formData()).get("file");
        if (!(file instanceof File)) throw new Problem("Choose a file.");
        const bot = new URL(req.url).searchParams.get("bot");
        return { path: await saveUpload(bot ? myBot(user, bot) : user, file) };
      }),
    },
    "/api/artifacts": { GET: guard((_req, user) => withMine(user, listAllArtifacts(user))) },
    // Pinned chats are marked in the list of chats. Here are the pinned artifacts, the first pinned one on top.
    "/api/pins": {
      GET: guard((_req, user) => { const ids = all<{ item_id: string }>("SELECT item_id FROM pins WHERE user_id = ? ORDER BY at", user.id).map((pin) => pin.item_id); return withMine(user, ids.length ? listAllArtifacts(user).filter((item) => ids.includes(item.id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)) : []); }),
      PUT: guard(async (req, user) => {
        const { id, on } = await read(req, z.object({ id: z.string().max(100), on: z.boolean() }));
        if (!on) run("DELETE FROM pins WHERE user_id = ? AND item_id = ?", user.id, id);
        else if (getChat(id)?.user_id === user.id || listAllArtifacts(user).some((item) => item.id === id)) run("INSERT OR IGNORE INTO pins (user_id, item_id, at) VALUES (?, ?, ?)", user.id, id, Date.now());
        else throw new Problem("This is gone.", 404);
        publish(user.id, { type: "chats" });
      }),
    },
    "/api/artifacts/:id": {
      GET: guard((req, user) => {
        const found = openArtifact(user, req.params.id), mine = canEditArtifact(user, found), shared = artifactLevel(user, found) !== null, chat = found.chat_id ? getChat(found.chat_id) : null;
        if (!mine && !shared) audit(user.id, "artifact_viewed", { person: found.user_id, artifact: found.id });
        return { id: found.id, title: found.title, kind: found.kind, mime: found.mime, chatId: chat && canOpenChat(user, chat) ? chat.id : null, mine, shared: Boolean(shared), changed: Object.keys(getSaved(found.id).saved).length > 0, versions: listVersions(found.id),
          chats: chatsWith(user, found).map((chat) => ({ id: chat.id, bot: getBot(chat.user_id)?.id ?? null })), level: artifactLevel(user, found), canShare: canShareArtifact(user, found), maker: getUser(found.user_id)!.name, sharedWith: canShareArtifact(user, found) ? sharedPeople(found.id).length : 0, items: itemsOf(found.id), history: historyOf(found.id) };
      }),
      PATCH: guard(async (req, user) => {
        const found = myArtifact(user, req.params.id), { title } = await read(req, z.object({ title: z.string().trim().min(1).max(100) }));
        renameArtifact(found.id, title, user.name); tellArtifact(found, { type: "artifact-changes" }); publish(found.user_id, { type: "chats" });
      }),
      DELETE: guard((req, user) => {
        const found = myArtifact(user, req.params.id);
        deleteArtifact(found.id);
        audit(user.id, "artifact_deleted", { title: found.title });
      }),
    },
    // What the person types into an artifact. It belongs to the artifact, so every version shows it.
    "/api/artifacts/:id/saved": {
      GET: guard((req, user) => getSaved(openArtifact(user, req.params.id).id)),
      // Only what changed is sent, and the others who have it open see it too.
      PUT: guard(async (req, user) => {
        const found = typeArtifact(user, req.params.id), shape = z.record(z.string().max(200), z.json());
        mergeSaved(found.id, await read(req, z.object({ set: shape, was: shape, drop: z.array(z.string().max(200)).max(10_000) })));
        tellArtifact(found, { type: "artifact-saved" });
      }),
      DELETE: guard((req, user) => { const found = typeArtifact(user, req.params.id); setSaved(found.id, { saved: {}, was: {} }); tellArtifact(found, { type: "artifact-saved" }); }),
    },
    "/api/artifacts/:id/share": {
      GET: guard((req, user) => shareList(user, shareArtifact(user, req.params.id))),
      PUT: guard(async (req, user) => {
        const found = shareArtifact(user, req.params.id), body = await read(req, z.object({ person: z.string(), level: z.enum(["off", "view", "edit"]) })), target = person(body.person);
        if (target.id === found.user_id) throw new Problem("This person made it.");
        share(found, target.id, body.level);
        audit(user.id, "artifact_shared", { artifact: found.id, title: found.title, person: target.id, level: body.level });
      }),
    },
    "/api/artifacts/:id/say": { POST: guard(fromArtifact) },
    "/api/artifacts/:id/:version": { GET: guard((req, user) => serveArtifact(openArtifact(user, req.params.id), Number(req.params.version), new URL(req.url).searchParams, req.headers.get("if-none-match"))) },
    "/api/artifacts/:id/:version/picture": { GET: guard((req, user) => servePicture(openArtifact(user, req.params.id), Number(req.params.version), new URL(req.url).searchParams, req.headers.get("if-none-match"))) },
    "/api/artifacts/:id/:version/data": { GET: guard((req, user) => newData(openArtifact(user, req.params.id), Number(req.params.version), Number(new URL(req.url).searchParams.get("from")))) },
    "/api/schedules": { GET: guard((_req, user) => listJobs(user)) },
    "/api/schedules/:job": { PATCH: guard(changeJob), DELETE: guard(changeJob) },
    "/api/memory": memoryRoutes((_req, user) => user),
    "/api/bots/:id/memory": memoryRoutes((req, user) => managedBot(user, req.params.id)),
    "/api/style": {
      GET: guard((_req, user) => ({ ...styleOf(user), full: soulText(styleOf(user)) })),
      PUT: guard(async (req, user) => {
        setStyle(user, await read(req, styleShape));
        writeProfileConfig(user); refreshChats(user);
        return { ...styleOf(user), full: soulText(styleOf(user)) };
      }),
    },
    "/api/tools": { GET: guard((_req, user) => builtIn(user)) },
    "/api/skills": {
      GET: guard((_req, user) => skillRows(user)),
      POST: guard(async (req, user) => { const body = await read(req, skillBody.extend({ name: z.string().trim().min(1).max(60) })), name = newSkill(user, body.name, body.description, body.body); refreshChats(user); return { name }; }),
    },
    "/api/skills/:name": {
      GET: guard((req, user) => skillView(user, req.params.name)),
      PUT: guard(async (req, user) => { editSkill(user, req.params.name, await read(req, skillBody)); refreshChats(user); }),
      PATCH: guard(async (req, user) => { setSkill(user, req.params.name, (await read(req, z.object({ on: z.boolean() }))).on); tellSkills([user]); }),
      DELETE: guard((req, user) => { tellSkills([user, ...deleteSkill(user, req.params.name)]); audit(user.id, "skill_deleted", { name: req.params.name }); }),
    },
    "/api/skills/:name/file": { GET: guard((req, user) => { const query = new URL(req.url).searchParams; return skillFile(user, req.params.name, query.get("path") ?? "SKILL.md", Number(query.get("version")) || undefined); }) },
    "/api/skills/:name/copy": { POST: guard((req, user) => { const name = copySkill(user, req.params.name); refreshChats(user); return { name }; }) },
    "/api/skills/:name/back": { POST: guard(async (req, user) => { backTo(user, req.params.name, (await read(req, z.object({ version: z.number().int() }))).version); refreshChats(user); }) },
    "/api/skills/:name/share": {
      GET: owner((req, user) => shareChoices(user, req.params.name)),
      PUT: owner(async (req, user) => {
        const body = await read(req, z.object({ everyone: z.boolean(), people: z.array(z.string()) }));
        tellSkills(shareSkill(user, req.params.name, body.everyone, body.people));
        audit(user.id, "skill_shared", { name: req.params.name, ...body });
      }),
    },
    "/api/skills/:name/push": { POST: owner((req, user) => { const people = pushSkill(user, req.params.name); tellSkills(people); audit(user.id, "skill_pushed", { name: req.params.name }); return { people: people.length }; }) },
    "/api/commands": { GET: guard((req, user) => { const bot = new URL(req.url).searchParams.get("bot"); return skillCommands(bot ? myBot(user, bot) : user); }) },
    "/api/apps": {
      GET: guard((_req, user) => ({ mine: all<Mcp>("SELECT * FROM mcps WHERE owner_id = ? ORDER BY name", user.id).map(showMcp), company: all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").filter((mcp) => accessFor(user, mcp).can_use).map((mcp) => ({ ...showMcp(mcp), can_change: accessFor(user, mcp).can_change })) })),
      POST: guard(async (req, user) => { const body = await read(req, mcpShape); const result = await addMcp(user.id, body.name, body.url, body.key); audit(user.id, "app_added", { name: body.name, url: body.url }); return result; }),
    },
    "/api/apps/:id": {
      POST: guard(async (req, user) => { const mcp = appToChange(user, req.params.id); try { return await connect(mcp); } catch (error) { throw new Problem(`Could not connect: ${(error as Error).message.slice(0, 200)}`); } }),
      DELETE: guard(async (req, user) => { await dropApp(req.params.id, user.id); audit(user.id, "app_removed", { id: req.params.id }); }),
    },
    "/api/apps/:id/check": { POST: guard(async (req, user) => { const mcp = appToChange(user, req.params.id); return { status: isHermesApp(mcp) && mcp.status !== "connected" && !isWatched(mcp) ? await checkSignIn(mcp) : mcp.status }; }) },
    // The apps Hermes can connect.
    "/api/app-list": { GET: guard(async () => { try { return (await hermesApps()).map((app) => ({ url: linkOf(app), slug: app.slug, name: app.name, text: app.description, kind: app.category })); } catch (error) { console.error(`app list: ${(error as Error).message}`); return []; } }) },
    "/api/app-logo/:slug": { GET: guard(async (req) => {
      const found = await logo(req.params.slug).catch(() => null);
      return found ? new Response(found.body, { headers: { "Content-Type": found.type, "Cache-Control": "private, max-age=604800", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" } }) : new Response(null, { status: 404 });
    }) },
    [CLIENT_PAGE]: () => Response.json(clientPage(), { headers: { "Cache-Control": "public, max-age=300" } }),
    "/oauth/callback": { GET: guard(async (req, user) => {
      const query = new URL(req.url).searchParams, state = query.get("state") ?? "", mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", state.split(".")[0]);
      const bot = mcp?.owner_id ? getBot(mcp.owner_id) : null;
      if (!mcp || (bot ? !canManageBot(user, bot.id) : mcp.owner_id ? mcp.owner_id !== user.id : user.role !== "owner")) throw new Problem("This sign-in link is not yours.", 403);
      const back = (result: string) => Response.redirect(`${bot ? `/agents/${bot.id}/settings/apps` : mcp.owner_id ? "/agents/me/settings/apps" : "/settings/company"}?${result}=${encodeURIComponent(mcp.name)}`, 303);
      const code = query.get("code");
      if (!code) return back("signin_failed");
      try { await finishSignIn(mcp, state, code); } catch (error) { console.error(`sign-in for ${mcp.name}: ${(error as Error).message}`); return back("signin_failed"); }
      return back("added");
    }) },

    "/api/bots": {
      GET: guard(async (req, user) => {
        const rows = botsFor(user).map((bot) => botRow(user, bot));
        if (!new URL(req.url).searchParams.has("next")) return rows;
        // When Hermes is restarting, the page still opens, only without the next times.
        return Promise.all(rows.map(async (row) => ({ ...row, next: (await listJobs(getUser(row.id)!).catch(() => [])).flatMap((job) => job.on && job.next ? [job.next] : []).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null })));
      }),
      POST: staff(async (req, user) => {
        const body = await read(req, botShape.extend({ apps: z.array(z.object({ id: z.string(), level: levelShape })).default([]), people: z.array(z.string()).default([]), first: z.string().trim().max(20_000).optional() }));
        freeName(body.name);
        return { id: (await makeBot(user, body)).id };
      }),
    },
    "/api/bot-choices": { GET: staff((_req, user) => ({ face: freeFace(), apps: appChoices(user).map(({ mcp, levels }) => ({ ...showMcp(mcp), levels })), people: peopleForBots(user).map(({ id, name }) => ({ id, name })) })) },
    "/api/bots/:id": {
      GET: guard((req, user) => botView(user, myBot(user, req.params.id))),
      PATCH: guard(async (req, user) => {
        const bot = managedBot(user, req.params.id), body = await read(req, botShape.extend({ on: z.boolean() }).partial());
        if (body.name) { freeName(body.name, bot.id); run("UPDATE users SET name = ? WHERE id = ?", body.name, bot.id); }
        if (body.face) run("UPDATE users SET face = ? WHERE id = ?", body.face, bot.id);
        if (body.job) run("UPDATE bots SET job = ? WHERE user_id = ?", body.job, bot.id);
        if (body.label !== undefined) run("UPDATE bots SET label = ? WHERE user_id = ?", body.label, bot.id);
        if (body.name || body.job || body.label !== undefined) { writeProfileConfig(getUser(bot.id)!); refreshChats(bot); }
        if (body.on !== undefined && body.on !== Boolean(bot.active)) {
          run("UPDATE users SET active = ? WHERE id = ?", Number(body.on), bot.id);
          try { if (body.on) await awake(bot); else await quiet(bot); }
          catch (error) { run("UPDATE users SET active = ? WHERE id = ?", bot.active, bot.id); console.error(`switch of ${bot.profile}: ${(error as Error).message}`); throw new Problem(`Hermes does not answer now, so ${bot.name} was not turned ${body.on ? "on" : "off"}. Try again in a minute.`, 503); }
        }
        audit(user.id, "bot_changed", { id: bot.id, name: body.name, job: Boolean(body.job), on: body.on });
        publish(bot.id, { type: "chats" });
      }),
    },
    // How it talks, its rules and what it asks before. "full" is everything it reads about itself.
    "/api/bots/:id/style": {
      GET: guard((req, user) => { const bot = managedBot(user, req.params.id); return { ...styleOf(bot), full: botSoul(bot) }; }),
      PUT: guard(async (req, user) => {
        const bot = managedBot(user, req.params.id);
        setStyle(bot, { ...await read(req, styleShape), text: null });
        writeProfileConfig(bot); refreshChats(bot); audit(user.id, "bot_changed", { id: bot.id, style: true });
        return { ...styleOf(bot), full: botSoul(bot) };
      }),
    },
    "/api/bots/:id/skills": { GET: guard((req, user) => skillRows(managedBot(user, req.params.id))) },
    "/api/bots/:id/skills/:name": { PATCH: guard(async (req, user) => { const bot = managedBot(user, req.params.id), { on } = await read(req, z.object({ on: z.boolean() })); setSkill(bot, req.params.name, on); tellSkills([bot]); audit(user.id, "bot_changed", { id: bot.id, skill: req.params.name, on }); }) },
    "/api/bots/:id/people": { PATCH: guard(async (req, user) => {
      const bot = managedBot(user, req.params.id), body = await read(req, z.object({ person: z.string(), on: z.boolean() }));
      setBotPerson(bot.id, person(body.person).id, body.on);
      audit(user.id, "bot_person_changed", { bot: bot.id, ...body });
      publish(bot.id, { type: "chats" });
    }) },
    "/api/bots/:id/apps": {
      PATCH: guard(async (req, user) => {
        const bot = managedBot(user, req.params.id), body = await read(req, z.object({ app: z.string(), level: levelShape }));
        const choice = appChoices(user, bot.id).find(({ mcp }) => mcp.id === body.app);
        if (!choice) throw new Problem("App not found.", 404);
        if (!choice.levels.includes(body.level)) throw new Problem("You can only give a bot what you may do yourself.", 403);
        giveLevel(bot.id, body.app, body.level);
        audit(user.id, "access_changed", { bot: bot.id, ...body });
      }),
      POST: guard(async (req, user) => {
        const bot = managedBot(user, req.params.id), body = await read(req, mcpShape), result = await addMcp(bot.id, body.name, body.url, body.key);
        audit(user.id, "app_added", { bot: bot.name, name: body.name, url: body.url });
        return result;
      }),
    },
    "/api/bots/:id/apps/:app": { DELETE: guard(async (req, user) => {
      const bot = managedBot(user, req.params.id);
      await dropApp(req.params.app, bot.id); audit(user.id, "app_removed", { bot: bot.name, id: req.params.app });
    }) },
    "/api/bots/:id/artifacts": { GET: guard((req, user) => withMine(user, listBotArtifacts(user, myBot(user, req.params.id)))) },
    "/api/bots/:id/schedules": { GET: guard((req, user) => listJobs(myBot(user, req.params.id))) },
    "/api/bots/:id/schedules/:job": { PATCH: guard((req, user) => changeJob(req, managedBot(user, req.params.id))), DELETE: guard((req, user) => changeJob(req, managedBot(user, req.params.id))) },
    // Someone else's private chat with a bot, to read only.
    "/api/bots/:id/chats/:chat": { GET: owner(async (req, user) => {
      const bot = myBot(user, req.params.id), chat = getChat(req.params.chat);
      if (chat?.user_id !== bot.id) throw new Problem("Chat not found.", 404);
      audit(user.id, "chat_viewed", { person: chat.person_id, bot: bot.id, chat: chat.id });
      const items = await chatItems(bot, chat.id);
      return { title: chat.title, items, ...artifactsFor(bot, chat.id, items) };
    }) },

    "/api/people": {
      GET: staff((_req, user) => all<User>("SELECT * FROM users WHERE id NOT IN (SELECT user_id FROM bots) ORDER BY name").map((item) => ({ ...showUser(item, user), ...(user.role === "owner" ? { apps: Object.fromEntries(all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL").map((mcp) => [mcp.id, accessFor(item, mcp)])) } : {}) }))
        .sort((a, b) => ORDER.indexOf(a.role) - ORDER.indexOf(b.role))),
      POST: staff(async (req, user) => {
        const body = await read(req, z.object({ name: z.string().trim().min(1, "Add a name.").max(60), email: z.email("Add a real email address.").max(200), password, /** Company apps this person starts with. Only the owner chooses them. */ apps: z.array(z.string().max(100)).max(100).default([]) }));
        if (body.apps.length && user.role !== "owner") throw new Problem(NOT_YOU, 403);
        if (one("SELECT 1 AS found FROM users WHERE email = ?", body.email.toLowerCase())) throw new Problem("Someone already uses that email.");
        if (one("SELECT 1 AS found FROM users JOIN bots ON bots.user_id = users.id WHERE users.name = ? COLLATE NOCASE", body.name)) throw new Problem("A bot already has that name. Add the last name too, so nobody mixes them up.");
        const wrong = await emailProblem(body.email);
        if (wrong) throw new Problem(wrong);
        const { apps, ...who } = body, added = await createUser({ ...who, role: "user" }), given = all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL").filter((mcp) => apps.includes(mcp.id));
        // Everyone starts with reading only. More is chosen on the page of the person.
        for (const mcp of given) if (isMeta(mcp)) giveLevel(added.id, mcp.id, "read"); else run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 0)", mcp.id, added.id);
        audit(user.id, "person_added", { id: added.id, name: added.name, apps: given.map((mcp) => mcp.name) });
        return showUser(added, user);
      }),
    },
    "/api/people/:id": {
      // An admin sees who it is and, in a box of its own, the token use. Chats, memory and rights are for the owner.
      GET: staff((req, user) => { const target = person(req.params.id); return user.role === "owner" ? personView(target) : showUser(target, user); }),
      DELETE: staff(async (req, user) => {
        const target = person(req.params.id), { name } = await read(req, z.object({ name: z.string().max(200) }));
        // Nobody learns here that this account is the owner's.
        if (target.role === "owner") throw new Problem("Something went wrong. Please try again.", 500);
        if (target.id === user.id) throw new Problem("You cannot delete your own account.");
        if (name.trim().toLowerCase() !== target.name.trim().toLowerCase()) throw new Problem("The name is not the same. Nothing was deleted.");
        await deletePerson(user, target);
      }),
      // An admin can give a new password to someone who forgot theirs. Everything else is for the owner.
      PATCH: staff(async (req, user) => {
        const target = person(req.params.id), body = await read(req, z.object({ active: z.boolean(), password, admin: z.boolean() }).partial());
        if (user.role !== "owner" && (isStaff(target) || body.active !== undefined || body.admin !== undefined)) throw new Problem(NOT_YOU, 403);
        if (body.password) run("UPDATE users SET password_hash = ? WHERE id = ?", await hashPassword(body.password), target.id);
        if (body.active !== undefined) {
          if (target.role === "owner") throw new Problem("The owner cannot be turned off.");
          run("UPDATE users SET active = ? WHERE id = ?", Number(body.active), target.id);
          // Off counts at once, also when Hermes does not answer.
          if (!body.active) { run("DELETE FROM logins WHERE user_id = ?", target.id); hangUp(target.id); }
          try { if (body.active) await awake(target); else await quiet(target); }
          catch (error) { console.error(`switch of ${target.profile}: ${(error as Error).message}`); throw new Problem(`${target.name} is turned ${body.active ? "on" : "off"}, but Hermes does not answer, so their schedules could not be ${body.active ? "started" : "paused"}. Turn it ${body.active ? "off and on" : "on and off"} again in a minute.`, 503); }
        }
        if (body.admin !== undefined && target.role !== "owner") run("UPDATE users SET admin = ? WHERE id = ?", Number(body.admin), target.id);
        if (body.password && target.id !== user.id) { run("DELETE FROM logins WHERE user_id = ?", target.id); hangUp(target.id); }
        audit(user.id, "person_changed", { id: target.id, active: body.active, admin: body.admin, password: Boolean(body.password) });
      }),
    },
    "/api/people/:id/chats/:chat": { GET: owner(async (req, user) => {
      const target = person(req.params.id), chat = getChat(req.params.chat);
      if (chat?.user_id !== target.id) throw new Problem("Chat not found.", 404);
      audit(user.id, "chat_viewed", { person: target.id, chat: chat.id });
      const items = await chatItems(target, chat.id);
      return { title: chat.title, items, ...artifactsFor(target, chat.id, items) };
    }) },
    "/api/people/:id/artifacts": { GET: owner((req) => listArtifacts(person(req.params.id))) },
    "/api/people/:id/tokens": { GET: staff((req, user) => tokenUse(Number(new URL(req.url).searchParams.get("days")) || 30, user.role === "owner", person(req.params.id))) },
    "/api/people/:id/memory": { DELETE: owner(async (req, user) => { const target = person(req.params.id), body = await read(req, memoryShape); deleteMemory(target, body.kind, body.text); audit(user.id, "memory_deleted", { person: target.id }); }) },
    "/api/people/:id/schedules": { GET: owner((req) => listJobs(person(req.params.id))) },
    "/api/people/:id/schedules/:job": { PATCH: owner((req) => changeJob(req, person(req.params.id))), DELETE: owner((req) => changeJob(req, person(req.params.id))) },
    "/api/people/:id/apps/:app": { DELETE: owner(async (req, user) => { await dropApp(req.params.app, req.params.id); audit(user.id, "app_removed", { person: req.params.id, id: req.params.app }); }) },
    "/api/people/:id/tools": { PATCH: owner(async (req, user) => {
      const target = person(req.params.id), body = await read(req, z.object({ tool: z.enum(TOOLS.map((tool) => tool.id) as [string, ...string[]]), on: z.boolean() }));
      if (body.on) run("DELETE FROM tools_off WHERE user_id = ? AND tool = ?", target.id, body.tool); else run("INSERT OR IGNORE INTO tools_off (user_id, tool) VALUES (?, ?)", target.id, body.tool);
      writeProfileConfig(target);
      audit(user.id, "tool_changed", { person: target.id, ...body });
    }) },
    "/api/people/:id/access": { PATCH: owner(async (req, user) => {
      const target = person(req.params.id), body = await read(req, z.object({ app: z.string(), can_use: z.boolean().optional(), can_change: z.boolean().optional(), auto: z.boolean().default(false) }));
      const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ? AND owner_id IS NULL", body.app);
      if (!mcp) throw new Problem("App not found.", 404);
      const now = accessFor(target, mcp);
      if (isMeta(mcp)) giveLevel(target.id, mcp.id, body.can_use === false ? "off" : body.can_change ? body.auto ? "auto" : "ask" : "read"); else
      run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET can_use = excluded.can_use, can_change = excluded.can_change", mcp.id, target.id, Number(body.can_use ?? now.can_use), body.can_change && body.auto ? 2 : Number(body.can_change ?? now.can_change));
      audit(user.id, "access_changed", { person: target.id, app: mcp.name, can_use: body.can_use, can_change: body.can_change, auto: body.auto });
    }) },
    // What each person and each agent may do with each company app.
    "/api/access": { GET: owner(() => {
      const apps = all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name"), row = (item: User) => ({ ...showUser(item), levels: Object.fromEntries(apps.map((mcp) => [mcp.id, levelOf(accessFor(item, mcp))])) });
      return { apps: apps.map(showMcp), people: all<User>("SELECT * FROM users WHERE id NOT IN (SELECT user_id FROM bots) ORDER BY role, name").map(row), agents: all<User>("SELECT * FROM users WHERE id IN (SELECT user_id FROM bots) ORDER BY name").map(row) };
    }) },
    "/api/company": {
      GET: owner(() => all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL ORDER BY name").map(showMcp)),
      POST: owner(async (req, user) => {
        const body = await read(req, mcpShape), result = await addMcp(null, body.name, body.url, body.key);
        if (!isMetaUrl(new URL(body.url).href)) run("INSERT INTO mcp_access (mcp_id, user_id, can_use, can_change) VALUES (?, ?, 1, 0)", result.id, user.id);
        audit(user.id, "company_app_added", { name: body.name, url: body.url });
        return result;
      }),
    },
    // Who may do what in Meta, with the main switch.
    "/api/meta": {
      GET: owner(() => {
        const mcp = metaApp(), row = (item: User) => ({ ...showUser(item), ...ruleFor(item.id, mcp!.id), used: one<{ count: number }>("SELECT COUNT(*) AS count FROM meta_budgets WHERE mcp_id = ? AND user_id = ?", mcp!.id, item.id)!.count });
        return { actions: ACTIONS, later: LATER, app: mcp && { ...showMcp(mcp), on: !mcp.off },
          people: mcp ? all<User>("SELECT * FROM users WHERE id NOT IN (SELECT user_id FROM bots) ORDER BY role, name").map(row) : [], agents: mcp ? all<User>("SELECT * FROM users WHERE id IN (SELECT user_id FROM bots) ORDER BY name").map(row) : [] };
      }),
      PATCH: owner(async (req, user) => { const mcp = metaApp(); if (!mcp) throw new Problem("Meta is not connected."); switchMeta(user, mcp, (await read(req, z.object({ on: z.boolean() }))).on); }),
    },
    "/api/meta/accounts": { GET: owner(async () => { const mcp = metaApp(); if (!mcp) throw new Problem("Meta is not connected."); try { return await metaAccounts(mcp); } catch (error) { throw new Problem(`Meta did not give its accounts: ${(error as Error).message.slice(0, 200)}`, 502); } }) },
    "/api/meta/rules/:id": { PUT: owner(async (req, user) => {
      const mcp = metaApp(), target = getUser(req.params.id);
      if (!mcp || !target) throw new Problem("Not found.", 404);
      const body = await read(req, z.object({ actions: z.array(z.enum(ACTIONS.map((item) => item.id) as [(typeof ACTIONS)[number]["id"]])), max: z.number().min(0).max(10_000_000).nullable(), accounts: z.array(z.string().max(60)).max(2000).nullable(), auto: z.boolean().default(false) }));
      setRule(target.id, mcp.id, { ...body, actions: [...new Set(body.actions)] });
      audit(user.id, "meta_rule_changed", { person: target.id, ...body });
    }) },
    "/api/analytics/uploads": { GET: owner((req) => uploads(Number(new URL(req.url).searchParams.get("days")) || 30)) },
    "/api/analytics/tokens": { GET: staff((req, user) => tokenUse(Number(new URL(req.url).searchParams.get("days")) || 30, user.role === "owner")) },
    // The one ChatGPT login all agents use.
    "/api/chatgpt": {
      GET: owner(() => chatGptState()),
      POST: owner(async (_req, user) => { try { await startSignIn(() => { forgetLimits(); audit(user.id, "chatgpt_connected", {}); void keepModelsFresh(); }); } catch (error) { console.error(`ChatGPT sign-in: ${(error as Error).message}`); throw new Problem("ChatGPT gave no code right now. Try again in a minute.", 502); } return chatGptState(); }),
      DELETE: owner(() => { cancelSignIn(); }),
    },
    // How much of the server each terminal may use.
    "/api/power": {
      GET: owner(() => ({ base: defaultPower(), cores: CORES, memory: MEMORY, rows: all<User>("SELECT * FROM users ORDER BY role, name").map((row) => ({ id: row.id, name: row.name, face: faceOf(row), agent: Boolean(getBot(row.id)), cpu: row.cpu, ram: row.ram })) })),
      PUT: owner(async (req, user) => { const body = await read(req, z.object({ cpu: cpuShape, ram: ramShape })); saveDefault(body); audit(user.id, "power_changed", body); await newPower(all<User>("SELECT * FROM users")); }),
    },
    "/api/power/now": { GET: owner(() => serverNow()) },
    "/api/power/:id": { PUT: owner(async (req, user) => {
      const target = getUser(req.params.id), body = await read(req, z.object({ cpu: cpuShape.nullable(), ram: ramShape.nullable() }));
      if (!target) throw new Problem("Not found.", 404);
      run("UPDATE users SET cpu = ?, ram = ? WHERE id = ?", body.cpu, body.ram, target.id); audit(user.id, "power_changed", { person: target.id, ...body });
      await newPower([getUser(target.id)!]);
    }) },
    "/api/analytics/limits": { GET: owner(() => chatGptLimits()) },
    "/api/company/:id": { DELETE: owner(async (req, user) => { await dropApp(req.params.id, null); forgetAccounts(req.params.id); audit(user.id, "company_app_removed", { id: req.params.id }); }) },
    "/api/*": () => Response.json({ error: "Not found" }, { status: 404 }),
  },
  fetch: () => new Response("Not found", { status: 404 }),
});
// Keep every profile on the current settings after an update.
void renewSettings(all<User>("SELECT * FROM users"));
for (const user of all<User>("SELECT * FROM users")) { applyPower(user).catch((error) => console.error(`limit of ${user.profile}: ${(error as Error).message}`)); }
// Its old name sounded like the Koup MCP, so bots mixed the two up. A name the owner chose stays.
run("UPDATE mcps SET name = 'Koup Database' WHERE url = ? AND name = 'Koup Data'", DATA_URL);
settleCards();
placeWaiting();
resumeRuns();
startScheduleDelivery();
startCare();
startCounting();
watchComputers();
void keepModelsFresh();
const cleanUp = () => { for (const user of all<User>("SELECT * FROM users")) try { deleteOld(user, PHOTOS, 24 * 3_600_000); } catch (error) { console.error(`old pictures of ${user.profile}: ${(error as Error).message}`); } };
cleanUp();
setInterval(cleanUp, 3_600_000);
setInterval(() => void checkAll(), 24 * 3_600_000); setTimeout(() => void checkAll(), 60_000);
// Open tabs are told, so they show the updating screen and not an error.
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => { tellEveryone({ type: "updating" }); setTimeout(() => process.exit(0), 250); });
console.log(`Koup is running at ${server.url}`);
