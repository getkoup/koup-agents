import { ARTIFACT_TOOL, artifactTool } from "./artifacts.ts";
import { all, audit, newId, one, run, type Mcp, type Note, type User } from "./db.ts";
import { callingChat, connectedProfiles, publish } from "./live.ts";
import { callTool, listTools, type AppTool } from "./outbound.ts";

type Access = { can_use: number; can_change: number };
type CallResult = { content: unknown[]; isError?: boolean };

const say = (text: string, isError = false): CallResult => ({ content: [{ type: "text", text }], isError });

/** Read fresh on every call, so turning something off works at once. */
export function accessFor(user: User, mcp: Mcp): Access {
  if (mcp.owner_id) return mcp.owner_id === user.id ? { can_use: 1, can_change: 1 } : { can_use: 0, can_change: 0 };
  return one<Access>("SELECT can_use, can_change FROM mcp_access WHERE mcp_id = ? AND user_id = ?", mcp.id, user.id) ?? { can_use: 0, can_change: 0 };
}
export const appsFor = (user: User) =>
  all<Mcp>("SELECT * FROM mcps WHERE (owner_id IS NULL OR owner_id = ?) AND status = 'connected' ORDER BY name", user.id).filter((mcp) => accessFor(user, mcp).can_use);

/** Finds an app by name. A shorter name is fine when only one app starts with it. */
function findApp(user: User, name: string) {
  const mine = appsFor(user), wanted = name.trim().toLowerCase(), close = wanted ? mine.filter((mcp) => mcp.name.toLowerCase().startsWith(wanted)) : [];
  return mine.find((mcp) => mcp.name.toLowerCase() === wanted) ?? (close.length === 1 ? close[0] : undefined);
}
const notFound = (user: User, name: unknown) => say(`This person has no app called "${name}". Their apps: ${appsFor(user).map((mcp) => mcp.name).join(", ") || "none"}. The owner turns company apps on in Koup settings.`, true);

export function addNote(chatId: string, kind: string, data: unknown, agentText: string | null = null, source: string | null = null, at = Date.now()) {
  const id = newId();
  const added = run("INSERT OR IGNORE INTO notes (id, chat_id, kind, data, agent_text, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, chatId, kind, JSON.stringify(data), agentText, source, at);
  if (!added.changes) return null;
  const owner = one<{ user_id: string }>("SELECT user_id FROM chats WHERE id = ?", chatId);
  if (owner) publish(owner.user_id, { type: "chat", chatId });
  return id;
}

async function apps(user: User, args: any): Promise<CallResult> {
  const mine = appsFor(user);
  if (!args.app) return say(JSON.stringify({ apps: mine.map((mcp) => ({ app: mcp.name, can_make_changes: Boolean(accessFor(user, mcp).can_change) })), next: "Call apps with an app name to see its tools." }));
  const mcp = findApp(user, String(args.app));
  if (!mcp) return notFound(user, args.app);
  const query = String(args.search ?? "").toLowerCase();
  const tools = (await listTools(mcp)).filter((tool) => !query || `${tool.name} ${tool.description ?? ""}`.toLowerCase().includes(query));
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
  if (tool.changes && !mcp.owner_id) {
    if (!accessFor(user, mcp).can_change) {
      audit(user.id, "app_change_blocked", { app: mcp.name, tool: tool.name });
      return say(`Not allowed: this person can read ${mcp.name} but not make changes or upload. The owner can allow it in Koup settings.`, true);
    }
    const chatId = callingChat(user.id);
    if (!chatId) return say("Not done: changes need a person to confirm them in a chat, so a schedule cannot make them. Report what you would have changed.", true);
    addNote(chatId, "confirm", { mcpId: mcp.id, app: mcp.name, tool: tool.name, args: input, status: "waiting" });
    return say("Not done yet. Koup is now showing the person a confirm card with these exact details. Tell them to check the card, then end your turn. Koup will tell you the outcome with their next message. Do not call this again.");
  }
  audit(user.id, "app_call", { app: mcp.name, tool: tool.name });
  return callTool(mcp, tool.name, input) as Promise<CallResult>;
}

function addApp(user: User, args: any): CallResult {
  const chatId = callingChat(user.id);
  if (!chatId) return say("Apps can only be added from a chat.", true);
  let url: URL;
  try { url = new URL(String(args.url)); } catch { return say("That is not a valid link. Ask the person for the app's MCP link.", true); }
  if (url.protocol !== "https:") return say("The link must start with https://. Apps that run as a program cannot be added here.", true);
  addNote(chatId, "add_app", { name: String(args.name || url.hostname).slice(0, 60), url: url.href, status: "waiting" });
  return say("Koup is now showing the person a card to add this app. They sign in there. Never ask for a password or key in the chat. Tell them to use the card, then end your turn.");
}

const tools = [
  { name: "apps", description: "List the apps this person can use (company apps such as Koup Data with the real client numbers: ad spend, leads, bookings, revenue; plus their own). Pass app to see its tools and their input.", inputSchema: { type: "object", properties: { app: { type: "string" }, tool: { type: "string" }, search: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "use_app", description: "Use one tool of an app. See apps first for the tool names and input. Tools that make changes show the person a confirm card.", inputSchema: { type: "object", properties: { app: { type: "string" }, tool: { type: "string" }, arguments: { type: "object" } }, required: ["app", "tool"] } },
  { name: "add_app", description: "Add an app (MCP) for this person from its https link. Shows them a card to approve.", inputSchema: { type: "object", properties: { name: { type: "string" }, url: { type: "string" } }, required: ["name", "url"] } },
  ARTIFACT_TOOL,
];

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
    case "tools/list": connectedProfiles.add(user.id); return answer({ tools });
    case "tools/call": {
      const args = message.params?.arguments ?? {};
      // Refused here and not with a 401, because Hermes would then stay disconnected after the person is turned on again.
      if (!user.active) return answer(say("This person's account is turned off.", true));
      if (message.params?.name === "artifact") {
        try { return answer(say(await artifactTool(user, args))); } catch (error) { return answer(say((error as Error).message.slice(0, 300), true)); }
      }
      try {
        switch (message.params?.name) {
          case "apps": return answer(await apps(user, args));
          case "use_app": return answer(await useApp(user, args));
          case "add_app": return answer(addApp(user, args));
          default: return answer(say("Unknown tool", true));
        }
      } catch (error) { return answer(say(`The app did not answer properly: ${(error as Error).message.slice(0, 300)}`, true)); }
    }
    default: return Response.json({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
  }
}

const textOf = (result: CallResult) => result.content.map((part: any) => part?.text ?? "").join("\n").slice(0, 4000);

/** The person pressed a button on a confirm card. Access is checked again because the owner may have changed it. */
export async function answerConfirm(user: User, note: Note, yes: boolean) {
  const data = JSON.parse(note.data);
  const save = (patch: object, agentText: string | null) => {
    run("UPDATE notes SET data = ?, agent_text = ?, told_agent = 0 WHERE id = ?", JSON.stringify({ ...data, ...patch }), agentText, note.id);
    publish(user.id, { type: "chat", chatId: note.chat_id });
  };
  // Only the first click gets past this line.
  const claimed = run("UPDATE notes SET data = json_set(data, '$.status', 'working') WHERE id = ? AND json_extract(data, '$.status') = 'waiting'", note.id);
  if (!claimed.changes) return;
  const what = `${data.app}: ${data.tool}`;
  if (!yes) { audit(user.id, "app_change_declined", { what }); return save({ status: "declined" }, `The person said no to "${what}". It was not done.`); }
  const mcp = one<Mcp>("SELECT * FROM mcps WHERE id = ?", data.mcpId);
  const access = mcp ? accessFor(user, mcp) : null;
  if (!mcp || !access?.can_use || !access.can_change) {
    audit(user.id, "app_change_blocked", { what });
    return save({ status: "blocked" }, `"${what}" was blocked because the owner turned it off. It was not done.`);
  }
  audit(user.id, "app_change_confirmed", { what, args: data.args });
  try {
    const result = await callTool(mcp, data.tool, data.args) as CallResult;
    const text = textOf(result);
    save({ status: result.isError ? "failed" : "done", result: text }, `The person confirmed "${what}". ${result.isError ? "It failed" : "It worked"}. Result: ${text}`);
  } catch (error) {
    // The request may have reached the app, so this must not claim that nothing happened.
    const text = (error as Error).message.slice(0, 300);
    save({ status: "unsure", result: text }, `The person confirmed "${what}" but the app did not answer (${text}). Check whether it happened before trying again.`);
  }
}
