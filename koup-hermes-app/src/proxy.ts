import { DATA_URL } from "./koup-data.ts";
import { GHL_URL, WINDSOR_URL } from "./windsor-ghl.ts";
import { toolName } from "./tool-name.ts";
import { ARTIFACT_TOOL, artifactTool } from "./artifacts.ts";
import { botAccess, botPeople, artifactLevel, botsFor, getBot, isStaff, nameTaken, LEVELS, levelOf, setBotPerson, setLevel, type Level } from "./bots.ts";
import { all, audit, newId, one, run, type Mcp, type Note, type User } from "./db.ts";
import { callingChat, connectedProfiles, liveRuns, publish } from "./live.ts";
import { DEFAULT_MODEL } from "./models.ts";
import { HermesError } from "./hermes.ts";
import { noteChanged, placeCard } from "./places.ts";
import { hermesApps, isDirect, isHermesApp, linkOf } from "./hermes-apps.ts";
import { callTool, listTools, type AppTool } from "./outbound.ts";
import { freeFace } from "./behave.ts";
import { checkMeta, isMetaUrl, hideAccounts, inTurn, isMeta, keepBudget, metaAccess, metaTools, noteSent, ruleFor, sameCard, setRule, type Check } from "./meta.ts";
import { addChange, artifactIn, doneElsewhere, endChange, getItem, setItem, suggestionIn, tellArtifact } from "./shares.ts";
import { createBot } from "./people.ts";
import { openMain, startRun } from "./runs.ts";
import { MESSAGES_TOOL, messagesTool, sendToBot, senderOf } from "./messages.ts";

type Access = { can_use: number; can_change: number };
type CallResult = { content: unknown[]; isError?: boolean };

const say = (text: string, isError = false): CallResult => ({ content: [{ type: "text", text }], isError });

/** Read fresh on every call, so turning something off works at once. */
export function accessFor(user: User, mcp: Mcp): Access {
  if (isMeta(mcp)) return metaAccess(user.id, mcp);
  if (getBot(user.id)) return botAccess(user.id, mcp);
  if (mcp.owner_id) return mcp.owner_id === user.id ? { can_use: 1, can_change: 1 } : { can_use: 0, can_change: 0 };
  return one<Access>("SELECT can_use, can_change FROM mcp_access WHERE mcp_id = ? AND user_id = ?", mcp.id, user.id) ?? { can_use: 0, can_change: 0 };
}
export const appsFor = (user: User) =>
  all<Mcp>("SELECT * FROM mcps WHERE status = 'connected' ORDER BY name").filter((mcp) => accessFor(user, mcp).can_use);

/** The apps this person can give a bot, and how far. An admin can only pass on what they may do themselves, and never Meta. What the bot already has is listed too. */
export function appChoices(user: User, botId = "") {
  const levels = (mcp: Mcp): readonly Level[] => {
    if (user.role === "owner" || mcp.owner_id === user.id || (botId && mcp.owner_id === botId)) return LEVELS;
    const access = mcp.owner_id || isMeta(mcp) ? null : accessFor(user, mcp);
    return !access?.can_use ? [] : access.can_change >= 2 ? LEVELS : access.can_change ? ["off", "read", "ask"] : ["off", "read"];
  };
  return all<Mcp>("SELECT * FROM mcps WHERE owner_id IS NULL OR owner_id = ?1 OR owner_id = ?2 OR id IN (SELECT mcp_id FROM mcp_access WHERE user_id = ?2 AND can_use = 1) ORDER BY name", user.id, botId)
    .map((mcp) => ({ mcp, levels: levels(mcp) })).filter(({ mcp, levels }) => levels.length || (botId && accessFor(getBot(botId)!, mcp).can_use));
}

/** What an app is for, so that nobody has to guess it from the name. It only informs: which one fits, the bot decides. */
const ABOUT: Record<string, string> = {
  [DATA_URL]: "The Koup database, read-only, with SQL. For breakdowns nothing else offers, for all clients at once, and to check a number.",
  [WINDSOR_URL]: "Spend and results straight from the ad platforms, to compare with.",
  [GHL_URL]: "Each client's CRM as it is now: contacts, conversations, pipelines, calendars.",
};
const aboutApp = (url: string) => ABOUT[url] ?? (isMetaUrl(url) ? "Meta itself: what is live there now, and uploading or changing ads. Knows no bookings or revenue."
  : /^https:\/\/[^/]+\.getkoup\.com\/api\/mcp$/.test(url) ? "Koup Platform: client numbers already calculated (leads, bookings, revenue, spend, sales, conversations) and the Ads Task Manager with the ads waiting for upload." : undefined);

/** Finds an app by name. A shorter name is fine when only one app starts with it. */
function findApp(user: User, name: string) {
  const mine = appsFor(user), wanted = name.trim().toLowerCase(), close = wanted ? mine.filter((mcp) => mcp.name.toLowerCase().startsWith(wanted)) : [];
  return mine.find((mcp) => mcp.name.toLowerCase() === wanted) ?? (wanted === "koup data" ? mine.find((mcp) => mcp.url === DATA_URL) : undefined) ?? (close.length === 1 ? close[0] : undefined);
}
const notFound = (user: User, name: unknown) => say(`This person has no app called "${name}". Their apps: ${appsFor(user).map((mcp) => mcp.name).join(", ") || "none"}. An admin turns company apps on.`, true);

export function addNote(chatId: string, kind: string, data: unknown, agentText: string | null = null, source: string | null = null, at = Date.now()) {
  const id = newId();
  const added = run("INSERT OR IGNORE INTO notes (id, chat_id, kind, data, agent_text, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, chatId, kind, JSON.stringify(data), agentText, source, at);
  if (!added.changes) return null;
  if (kind === "confirm" || kind === "add_app") placeCard({ id, chat_id: chatId, created_at: at });
  noteChanged(id);
  return id;
}

async function apps(user: User, args: any): Promise<CallResult> {
  const mine = appsFor(user);
  if (!args.app) return say(JSON.stringify({ apps: mine.map((mcp) => ({ app: mcp.name, ...(aboutApp(mcp.url) ? { about: aboutApp(mcp.url) } : {}), can_make_changes: Boolean(accessFor(user, mcp).can_change) })), next: "Call apps with an app name to see its tools." }));
  const mcp = findApp(user, String(args.app));
  if (!mcp) return notFound(user, args.app);
  const query = String(args.search ?? "").toLowerCase();
  const tools = (isMeta(mcp) ? metaTools(user.id, mcp, await listTools(mcp)) : await listTools(mcp)).filter((tool) => !query || `${tool.name} ${tool.description ?? ""}`.toLowerCase().includes(query));
  const wanted = args.tool ? tools.filter((tool) => tool.name === args.tool) : tools;
  const full = wanted.length <= 12;
  return say(JSON.stringify({ app: mcp.name, tools: wanted.map((tool: AppTool) => ({ name: tool.name, description: full ? tool.description : tool.description?.slice(0, 140), ...(full ? { input: tool.inputSchema } : {}), makes_changes: tool.changes })), ...(full ? {} : { next: "Call apps again with app and tool to see one tool's input." }) }));
}

async function useApp(user: User, args: any): Promise<CallResult> {
  const mcp = findApp(user, String(args.app ?? ""));
  if (!mcp) return notFound(user, args.app);
  const tool = (await listTools(mcp)).find((item) => item.name === args.tool);
  if (!tool) return say(`${mcp.name} has no tool called "${args.tool}".`, true);
  const input = args.arguments && typeof args.arguments === "object" ? args.arguments : {};
  const bot = getBot(user.id), { can_change } = accessFor(user, mcp), meta = isMeta(mcp);
  const change = { mcpId: mcp.id, app: mcp.name, meta, tool: tool.name, action: "change", what: labelOf(tool.name, mcp.name), args: input };
  let check: Check | null = null;
  if (meta) {
    check = await checkMeta(user, mcp, tool, input);
    if (check.no) {
      audit(user.id, "app_change_blocked", { app: mcp.name, tool: tool.name, why: check.no });
      const { chatId } = await callingChat(user, "use_app", args);
      addChange(user, { ...change, action: check.action, client: check.client, target: check.target, what: whatOf(tool.name, check), status: "blocked", result: check.no, chatId });
      return say(`Not allowed, and nothing was sent to Meta: ${check.no} Tell the person this reason. Do not try another way around it.`, true);
    }
    if (check.read) { audit(user.id, "app_call", { app: mcp.name, tool: tool.name }); return hideAccounts(user, mcp, tool.name, await callTool(mcp, tool.name, input) as CallResult); }
    if (check.quiet) {
      audit(user.id, "app_call", { app: mcp.name, tool: tool.name });
      const result = await callTool(mcp, tool.name, input) as CallResult;
      if (!result.isError) noteSent(user, mcp, input);
      return result;
    }
  }
  if ((meta || tool.changes) && can_change >= 2) {
    const { chatId } = await callingChat(user, "use_app", args), from = chatId ? suggestionIn(chatId, args.suggestion) : null, other = from && doneElsewhere(from.artifact_id, from.item, chatId!);
    if (other) return say(`Not done: ${other.person} already did this suggestion at ${new Date(other.at).toISOString()} (${other.text}). Tell the person.`, true);
    const work = async () => {
      // An earlier change may have used up the maximum while this one waited for its turn.
      const now = meta ? await checkMeta(user, mcp, tool, input) : null;
      if (now?.no) return say(`Not allowed, and nothing was sent to Meta: ${now.no}`, true);
      audit(user.id, "app_change_by_bot", { app: mcp.name, tool: tool.name, args: input });
      const what = now ? whatOf(tool.name, now) : change.what, id = addChange(user, { ...change, ...(now ? { action: now.action, client: now.client, target: now.target, what } : {}), status: "working", chatId, artifactId: from?.artifact_id ?? (chatId ? artifactIn(chatId, args.artifact, (found) => artifactLevel(user, found) !== null) : null), item: from?.item });
      const end = (status: "done" | "failed" | "unsure", text: string) => { endChange(id, status, "By itself", text); if (from) setItem(from.artifact_id, from.item, status, user.name, what, chatId); };
      try {
        const result = await callTool(mcp, tool.name, input) as CallResult;
        if (now && !result.isError) keepBudget(user, mcp, now, result);
        end(result.isError ? "failed" : "done", textOf(result));
        return result;
      } catch (error) { if (now) keepBudget(user, mcp, now, null); end("unsure", (error as Error).message); throw error; }
    };
    return meta ? inTurn(mcp.id, work) : work();
  }
  // A personal app that a person added by link has no card. One connected through Hermes always has.
  if (meta || (tool.changes && (bot || !mcp.owner_id || isHermesApp(mcp) || isDirect(mcp.url)))) {
    if (!can_change) {
      audit(user.id, "app_change_blocked", { app: mcp.name, tool: tool.name });
      addChange(user, { ...change, status: "blocked", result: "No right to make changes", chatId: (await callingChat(user, "use_app", args)).chatId });
      return say(`Not allowed: this person can read ${mcp.name} but not make changes or upload. An admin can allow it.`, true);
    }
    const { chatId, unsure } = await callingChat(user, "use_app", args);
    if (unsure) return say(BUSY, true);
    if (!chatId) return say("Not done: changes need a person to confirm them in a chat, so a schedule cannot make them. Report what you would have changed.", true);
    const from = suggestionIn(chatId, args.suggestion), about = from?.artifact_id ?? artifactIn(chatId, args.artifact, (found) => artifactLevel(user, found) !== null), other = from && doneElsewhere(from.artifact_id, from.item, chatId);
    if (other) return say(`Not done: ${other.person} already did this suggestion at ${new Date(other.at).toISOString()} (${other.text}). Tell the person.`, true);
    const changeId = addChange(user, { ...change, ...(check ? { action: check.action, client: check.client, target: check.target, what: whatOf(tool.name, check) } : {}), status: "waiting", chatId, artifactId: about, item: from?.item });
    addNote(chatId, "confirm", { mcpId: mcp.id, app: mcp.name, tool: tool.name, args: input, status: "waiting", changeId, ...(check ? { say: check.say, title: labelOf(tool.name) } : {}), ...(about ? { artifactId: about } : {}), ...(from ? { item: from.item } : {}) });
    return say("Not done yet. Koup is now showing the person a confirm card with these exact details. Do not ask in words as well. Tell them in one line what the card is for, then end your turn. Koup wakes you up in this chat as soon as they answered, and then you go on. Do not call this again.");
  }
  audit(user.id, "app_call", { app: mcp.name, tool: tool.name });
  return callTool(mcp, tool.name, input) as Promise<CallResult>;
}

const labelOf = (tool: string, app = "") => toolName(tool.replace(/^ads_/, "").replace("activate_entity", "turn_on"), app).replace("update entity", "change").replace(/^./, (letter) => letter.toUpperCase());
const whatOf = (tool: string, check: Check) => [labelOf(tool), check.target, ...check.say.filter((line) => line.startsWith("Daily budget"))].filter(Boolean).join(" · ");

export const BUSY = "Not done: you are working in several chats right now, so Koup cannot tell where the card belongs. Wait a few seconds and try again.";
async function addApp(user: User, args: any): Promise<CallResult> {
  const bot = getBot(user.id), { chatId, unsure } = await callingChat(user, "add_app", args);
  if (unsure) return say(BUSY, true);
  if (!chatId) return say("Apps can only be added from a chat.", true);
  let url: URL;
  const wanted = String(args.name ?? "").trim().toLowerCase(), listed = args.url ? undefined : (await hermesApps().catch(() => [])).find((app) => app.name.toLowerCase() === wanted);
  if (listed) {
    addNote(chatId, "add_app", { name: listed.name, url: linkOf(listed), ...(bot ? { bot: bot.name } : {}), status: "waiting" });
    return say(`Koup is now showing the person a card to connect ${listed.name}. They sign in there. Never ask for a password or key in the chat. Tell them to use the card, then end your turn.`);
  }
  if (!args.url) return say(`"${args.name}" is not in the list of apps. The list: ${(await hermesApps().catch(() => [])).map((app) => app.name).join(", ")}. Any other app needs its https MCP link.`, true);
  try { url = new URL(String(args.url)); } catch { return say("That is not a valid link. Ask the person for the app's MCP link.", true); }
  if (url.protocol !== "https:") return say("The link must start with https://. Apps that run as a program cannot be added here.", true);
  if (isMetaUrl(url.href)) return say("Meta can only be added once, for the whole company.", true);
  addNote(chatId, "add_app", { name: String(args.name || url.hostname).slice(0, 60), url: url.href, ...(bot ? { bot: bot.name } : {}), status: "waiting" });
  return say("Koup is now showing the person a card to add this app. They sign in there. Never ask for a password or key in the chat. Tell them to use the card, then end your turn.");
}

export const tools = [
  { name: "apps", description: "List the apps this person can use, and what each is for: client numbers, ad tasks, the database, ads in Meta, the CRM, and their own apps. Pass app to see its tools and their input.", inputSchema: { type: "object", properties: { app: { type: "string" }, tool: { type: "string" }, search: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "use_app", description: "Use one tool of an app. See apps first for the tool names and input. Tools that make changes show the person a confirm card.", inputSchema: { type: "object", properties: { app: { type: "string" }, tool: { type: "string" }, arguments: { type: "object" }, suggestion: { type: "string", description: "Only when this change comes from a suggestion in an artifact: its id. Koup then shows the result there." }, artifact: { type: "string", description: "The id of the artifact this change is about, if any, so it is written there too. Give \"none\" when the chat is about an artifact but this change is not." } }, required: ["app", "tool"] } },
  { name: "add_app", description: "Connect an app for this person, for example Notion, Gmail or Slack: give only its name. An app that is not in the list needs its https MCP link as well. Shows them a card to approve.", inputSchema: { type: "object", properties: { name: { type: "string" }, url: { type: "string", description: "Only for an app that is not in the list." } }, required: ["name"] } },
  ARTIFACT_TOOL, MESSAGES_TOOL,
];

export const BOTS_TOOL = {
  name: "bots",
  description: "Koup bots, which the app shows as Agents: agents with their own job, apps, schedules and memory that chosen people can chat with. Only for admins, others are refused. Use this when the person wants a new bot or wants to give a bot work. "
    + "list = the bots, and the apps and people you can choose from. create = show the person a card to make a new bot (name, job, apps, people, first_message). tell = send a message to a bot (bot, message) and get its answer, for example to give it a new daily task; the bot makes its own schedules.",
  inputSchema: { type: "object", properties: {
    action: { type: "string", enum: ["list", "create", "tell"] }, name: { type: "string", description: "For create: a short name." },
    job: { type: "string", description: "For create: complete instructions in plain words: what it does, how it behaves, what it must not do." },
    apps: { type: "array", description: "For create. changes: read = only read, ask = a person confirms each change on a card, auto = makes changes by itself, also in schedules. Use auto only when the person clearly said so.", items: { type: "object", properties: { app: { type: "string" }, changes: { type: "string", enum: ["read", "ask", "auto"] } }, required: ["app"] } },
    people: { type: "array", description: "For create: names of people who may chat with it. The person who makes it always can.", items: { type: "string" } },
    first_message: { type: "string", description: "For create: what the bot is told as soon as it exists, for example which schedules to make and when." },
    bot: { type: "string", description: "For tell: the bot's name." }, message: { type: "string", description: "For tell." },
  }, required: ["action"] },
};
/** The people someone can give a bot to: all but themselves and whoever made it, who can use it anyway. */
export const peopleForBots = (user: User, botId = "") => all<User>("SELECT * FROM users WHERE active = 1 AND id <> ?1 AND id NOT IN (SELECT user_id FROM bots) AND id NOT IN (SELECT made_by FROM bots WHERE user_id = ?2 AND made_by IS NOT NULL) ORDER BY name", user.id, botId);
export const pick = <T extends { name: string }>(list: T[], name: unknown, what: string) => {
  const wanted = String(name ?? "").trim().toLowerCase(), same = list.filter((item) => item.name.toLowerCase() === wanted), close = wanted ? list.filter((item) => item.name.toLowerCase().startsWith(wanted)) : [];
  const found = same.length === 1 ? same[0] : !same.length && close.length === 1 ? close[0] : undefined;
  if (!found) throw new Error(`There is no single ${what} called "${name}". Choose from: ${list.map((item) => item.name).join(", ") || "none"}.`);
  return found;
};
async function bots(user: User, args: any): Promise<CallResult> {
  try {
    const mine = botsFor(user), choices = appChoices(user).filter(({ mcp }) => mcp.status === "connected"), apps = choices.map(({ mcp }) => mcp), people = peopleForBots(user);
    if (args.action === "list") return say(JSON.stringify({
      bots: mine.map((bot) => ({ name: bot.name, job: bot.job, on: Boolean(bot.active), apps: appsFor(bot).map((mcp) => ({ app: mcp.name, changes: levelOf(accessFor(bot, mcp)) })), people: people.filter((person) => botPeople(bot.id).includes(person.id)).map((person) => person.name) })),
      apps_to_choose: apps.map((mcp) => mcp.name), people_to_choose: people.map((person) => person.name),
    }));
    if (args.action === "create") {
      const name = String(args.name ?? "").replace(/\s+/g, " ").trim().slice(0, 60), job = String(args.job ?? "").trim().slice(0, 20_000), { chatId, unsure } = await callingChat(user, "bots", args);
      if (unsure) throw new Error(BUSY);
      if (!name || !job) throw new Error("Give the bot a name and a job.");
      if (!chatId) throw new Error("A bot can only be made from a chat.");
      const taken = nameTaken(name);
      if (taken) throw new Error(taken);
      const chosen = (Array.isArray(args.apps) ? args.apps : []).map((item: any) => { const mcp = pick(apps, item?.app ?? item, "app"); return { id: mcp.id, name: mcp.name, level: (["read", "ask", "auto"] as Level[]).find((level) => level === item?.changes) ?? "read" }; });
      for (const app of chosen) { const may = choices.find(({ mcp }) => mcp.id === app.id)!.levels; if (!may.includes(app.level)) throw new Error(`This person can give ${app.name} only: ${may.filter((level) => level !== "off").join(", ")}.`); }
      const who = (Array.isArray(args.people) ? args.people : []).filter((item: unknown) => String(item).trim().toLowerCase() !== user.name.toLowerCase()).map((item: unknown) => { const person = pick(people, item, "person"); return { id: person.id, name: person.name }; });
      addNote(chatId, "new_bot", { face: freeFace(), name, job, apps: chosen, people: who, first: String(args.first_message ?? "").trim().slice(0, 20_000), status: "waiting" });
      return say("Not made yet. Koup is now showing the person a card with these exact details. Tell them to check the card, then end your turn. Koup will tell you the outcome with their next message. Do not call this again.");
    }
    if (args.action === "tell") {
      const bot = pick(mine, args.bot, "bot"), message = String(args.message ?? "").trim().slice(0, 50_000);
      if (!message) throw new Error("Write the message for the bot.");
      if (!bot.active) throw new Error(`${bot.name} is turned off.`);
      audit(user.id, "bot_told", { bot: bot.name });
      return say(await sendToBot(await senderOf(user, "bots", args), bot, message, true, true));
    }
    throw new Error("action must be list, create or tell.");
  } catch (error) { return say((error as Error).message.slice(0, 600), true); }
}

/** Meta has its own, finer rules. What was chosen there stays. Without a choice, changes mean new ads and edits, not spending. */
export function giveLevel(id: string, appId: string, level: Level) {
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", appId)!;
  if (!isMeta(mcp)) return void setLevel(id, appId, level);
  const rule = ruleFor(id, appId), changes = rule.actions.some((action) => action !== "read");
  setRule(id, appId, { ...rule, auto: level === "auto", actions: level === "off" ? [] : level === "read" ? ["read"] : changes ? rule.actions : ["read", "upload", "edit"] });
}

/** Makes a bot with its apps and people. If there is a first message, the bot starts on it at once. */
export async function makeBot(maker: User, input: { face?: string; name: string; label?: string; job: string; apps: { id: string; level: Level }[]; people: string[]; first?: string }) {
  const bot = await createBot(input.name, input.job, input.face ?? freeFace(), input.label), may = appChoices(maker), people = new Set(peopleForBots(maker).map((person) => person.id));
  run("UPDATE bots SET made_by = ? WHERE user_id = ?", maker.id, bot.id);
  for (const app of input.apps) if (may.find(({ mcp }) => mcp.id === app.id)?.levels.includes(app.level)) giveLevel(bot.id, app.id, app.level);
  for (const id of input.people) if (people.has(id)) setBotPerson(bot.id, id, true);
  // A new shared bot looks after its job by itself. Who manages it can change how often, or turn it off.
  run("INSERT OR IGNORE INTO care (user_id, every, next_at) VALUES (?, 60, ?)", bot.id, Date.now() + 3_600_000);
  audit(maker.id, "bot_added", { id: bot.id, name: bot.name });
  publish(bot.id, { type: "chats" });
  if (input.first) startRun(bot, openMain(bot, maker, input.first, DEFAULT_MODEL, "medium"), input.first, [], [], maker);
  return bot;
}

/** The one MCP server every Hermes profile connects to. It speaks plain JSON over HTTP and keeps no session. */
export async function handleMcp(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const user = token ? one<User>("SELECT * FROM users WHERE mcp_token = ?", token) : null;
  if (!user) return Response.json({ error: "unauthorized" }, { status: 401 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const message = await request.json() as any;
  if (message.id === undefined) return new Response(null, { status: 202 });
  const answer = (result: unknown) => Response.json({ jsonrpc: "2.0", id: message.id, result });
  switch (message.method) {
    case "initialize": return answer({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "koup", version: "1.0.0" } });
    case "ping": return answer({});
    // Hermes asks for this list only once, and someone can become an admin later. So every person's agent has "bots", and Koup checks the right at each call.
    case "tools/list": connectedProfiles.add(user.id); return answer({ tools: getBot(user.id) ? tools : [...tools, BOTS_TOOL] });
    case "tools/call": {
      const args = message.params?.arguments ?? {};
      // Refused here and not with a 401, because Hermes would then stay disconnected after the person is turned on again.
      if (!user.active) return answer(say("This person's account is turned off.", true));
      if (message.params?.name === "artifact") {
        try { return answer(say(await artifactTool(user, args))); } catch (error) { return answer(say((error as Error).message.slice(0, 300), true)); }
      }
      if (message.params?.name === "messages") {
        try { return answer(say(await messagesTool(user, args))); } catch (error) { return answer(say((error as Error).message.slice(0, 600), true)); }
      }
      try {
        switch (message.params?.name) {
          case "apps": return answer(await apps(user, args));
          case "use_app": return answer(await useApp(user, args));
          case "add_app": return answer(await addApp(user, args));
          case "bots": return answer(isStaff(user) ? await bots(user, args) : say("This person cannot make or manage agents. An admin can.", true));
          default: return answer(say("Unknown tool", true));
        }
      } catch (error) { return answer(say(`The app did not answer properly: ${(error as Error).message.slice(0, 300)}`, true)); }
    }
    default: return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
}

const textOf = (result: CallResult) => result.content.map((part: any) => part?.text ?? "").join("\n").slice(0, 4000);

/** The person pressed a button on a confirm card. Access is checked again because it may have changed. `by` is the person when `user` is a bot. */
export async function answerConfirm(user: User, note: Note, yes: boolean, by = user) {
  const data = JSON.parse(note.data);
  const save = (patch: object, agentText: string | null) => {
    run("UPDATE notes SET data = ?, agent_text = ?, told_agent = 0 WHERE id = ?", JSON.stringify({ ...data, ...patch }), agentText, note.id);
    noteChanged(note.id);
  };
  // Only the first click gets past this line.
  const claimed = run("UPDATE notes SET data = json_set(data, '$.status', 'working') WHERE id = ? AND json_extract(data, '$.status') = 'waiting'", note.id);
  if (!claimed.changes) return;
  // The result also goes into Analytics and, for a suggestion, into the artifact it came from.
  const end = (status: "done" | "declined" | "failed" | "unsure" | "blocked", result: string | null = null) => {
    endChange(data.changeId, status, by.name, result);
    const said = one<{ what: string }>("SELECT what FROM changes WHERE id = ?", data.changeId ?? "")?.what ?? data.tool;
    const about = data.artifactId ? one<{ id: string; user_id: string }>("SELECT id, user_id FROM artifacts WHERE id = ?", data.artifactId) : null;
    if (about && !data.item) tellArtifact(about, { type: "artifact-changes" });
    if (about && data.item) setItem(data.artifactId, data.item, status === "blocked" ? "failed" : status, by.name, said, note.chat_id);
  };
  const what = `${data.app}: ${data.tool}`, who = by.id === user.id ? {} : { by: by.id };
  if (!yes) { audit(user.id, "app_change_declined", { what, ...who }); end("declined"); return save({ status: "declined" }, `The person said no to "${what}". It was not done.`); }
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", data.mcpId);
  const access = mcp ? accessFor(user, mcp) : null;
  if (!mcp || !access?.can_use || !access.can_change) {
    audit(user.id, "app_change_blocked", { what }); end("blocked", "This app was turned off.");
    return save({ status: "blocked" }, `"${what}" was blocked because this app was turned off. It was not done.`);
  }
  const other = data.artifactId && data.item ? doneElsewhere(data.artifactId, data.item, note.chat_id) : null;
  if (other) {
    // The suggestion stays done by the other person.
    endChange(data.changeId, "blocked", by.name, `${other.person} already did it.`);
    return save({ status: "blocked", why: `${other.person} already did this.` }, `"${what}" was not done, because ${other.person} already did this suggestion.`);
  }
  const work = async () => {
  let check: Check | null = null;
  if (isMeta(mcp)) {
    // Meta and the rules may have changed since the card was shown, so everything is looked at again.
    const tool = (await listTools(mcp).catch(() => [])).find((item) => item.name === data.tool);
    check = tool ? await checkMeta(user, mcp, tool, data.args).catch(() => null) : null;
    const why = !check ? "Koup could not check this with Meta." : check.no ?? (!sameCard(check.say, data.say) ? "Something changed in Meta since this card was made. Ask for it again." : null);
    if (why) { audit(user.id, "app_change_blocked", { what, why }); end("blocked", why); return save({ status: "blocked", why }, `"${what}" was not done: ${why}`); }
  }
  audit(user.id, "app_change_confirmed", { what, args: data.args, ...who });
  try {
    const result = await callTool(mcp, data.tool, data.args) as CallResult;
    const text = textOf(result);
    if (check && !result.isError) keepBudget(user, mcp, check, result);
    end(result.isError ? "failed" : "done", text);
    save({ status: result.isError ? "failed" : "done", result: text }, `The person confirmed "${what}". ${result.isError ? "It failed" : "It worked"}. Result: ${text}`);
  } catch (error) {
    // The request may have reached the app, so this must not claim that nothing happened.
    const text = (error as Error).message.slice(0, 300);
    if (check) keepBudget(user, mcp, check, null);
    end("unsure", text);
    save({ status: "unsure", result: text }, `The person confirmed "${what}" but the app did not answer (${text}). Check whether it happened before trying again.`);
  }
  };
  return isMeta(mcp) ? inTurn(mcp.id, work) : work();
}
/** Cards that Koup was busy with when it stopped. Nobody knows whether the app did it, so it is never done again by itself. */
export function settleCards() {
  for (const note of all<Note>("SELECT * FROM notes WHERE json_extract(data, '$.status') = 'working'")) {
    const data = JSON.parse(note.data), done = note.kind !== "confirm" ? "failed" : "unsure", result = note.kind === "confirm" ? "Koup restarted while the app was working." : "Koup restarted while it was working on this.";
    run("UPDATE notes SET data = ?, agent_text = ?, told_agent = 0 WHERE id = ?", JSON.stringify({ ...data, status: done, result }), note.kind === "confirm"
      ? `The person confirmed "${data.app}: ${data.tool}", but Koup restarted while the app was working. Check whether it happened before trying again.` : `The person said yes to "${data.name}", but Koup restarted meanwhile. Check whether it exists before trying again.`, note.id);
    if (data.artifactId && data.item) setItem(data.artifactId, data.item, done, getItem(data.artifactId, data.item)?.person ?? "", String(data.title ?? data.tool), note.chat_id);
  }
  run("UPDATE changes SET status = 'unsure', result = 'Koup restarted while the app was working.', done_at = ? WHERE status = 'working' OR (status = 'waiting' AND id IN (SELECT json_extract(data, '$.changeId') FROM notes WHERE kind = 'confirm' AND json_extract(data, '$.status') = 'unsure'))", Date.now());
}
