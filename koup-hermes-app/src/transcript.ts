import { findArtifacts, type ArtifactRef } from "./artifacts.ts";
import type { Note } from "./db.ts";
import { madePictures, withPictures } from "./files-in.ts";
import { toolName } from "./tool-name.ts";

export type Step = { id: string; tool: string; label: string; done: boolean; failed: boolean };
/** Not written by the person in the chat: a bot asks something, an answer comes back, or Koup woke the bot, for a check-in or to repair something. `asked` is who the bot works for. */
export type Talk = { kind: "ask" | "answer" | "wake" | "fix" | /** After a card. */ "go"; bot: boolean; name: string; asked?: string; /** In a group: the bot that waits for this answer. */ by?: string };
export type Item =
  | { id: string; type: "user"; text: string; files: string[]; from?: string; talk?: Talk; at: number; /** Written while the agent was still answering, and by whom. */ waiting?: boolean; by?: string }
  | { id: string; type: "assistant"; text: string; steps: Step[]; artifacts: ArtifactRef[]; at: number }
  | { id: string; type: "note"; kind: string; data: any; at: number };

const NOTES = /^<koup-notes>\n[\s\S]*?\n<\/koup-notes>\n\n/;
const FILES = /\n\n<koup-files>\n([\s\S]*?)\n<\/koup-files>$/;

/** The first line of what Koup itself says to a bot. */
const WOKEN: Partial<Record<Talk["kind"], string>> = { wake: "Koup woke you up for a check-in.", fix: "Koup saw a problem.", go: "The person answered your card in Koup." };
/** Adds what the agent must know (schedule results, confirmed uploads) and the attached files to the person's message. */
export function buildInput(text: string, files: string[], notes: string[], from = "", talk?: Talk) {
  if (talk && WOKEN[talk.kind]) notes = [WOKEN[talk.kind]!, ...notes];
  else if (talk) notes = [`${talk.kind === "ask" ? "Message" : "Answer"} from the ${talk.bot ? "bot" : "person"} ${talk.name}${talk.asked ? `, for ${talk.asked}` : ""}.`, ...notes];
  else if (from) notes = [`Message from ${from}.`, ...notes];
  const safe = (value: string) => value.replace(/<(\/?)koup-/g, "<$1 koup-");
  return (notes.length ? `<koup-notes>\n${notes.map(safe).join("\n\n")}\n</koup-notes>\n\n` : "") + safe(text)
    + (files.length ? `\n\n<koup-files>\n${files.join("\n")}\n</koup-files>` : "");
}
export function readInput(input: string) {
  const found = input.match(/^<koup-notes>\n(Message|Answer) from the (bot|person) (.+?)(?:, for (.+?))?(?: \(manages you\))?\.\n/);
  const woken = (["wake", "fix", "go"] as const).find((kind) => input.startsWith(`<koup-notes>\n${WOKEN[kind]}\n`));
  const talk: Talk | null = woken ? { kind: woken, bot: true, name: "Koup" } : found && { kind: found[1] === "Message" ? "ask" : "answer", bot: found[2] === "bot", name: found[3]!, ...(found[4] ? { asked: found[4] } : {}) };
  const body = input.replace(NOTES, ""), from = talk ? undefined : input.match(/^<koup-notes>\nMessage from (.+?)(?: \((?:manages you|the owner)\))?\.\n/)?.[1];
  const match = body.match(FILES);
  return { text: match ? body.slice(0, match.index) : body, files: match ? match[1].split("\n") : [], ...(from ? { from } : {}), ...(talk ? { talk } : {}) };
}

const short = (value: unknown, length = 70) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > length ? `${text.slice(0, length)}…` : text;
};

export function stepLabel(tool: string, args: any, preview = ""): string {
  const detail = short(preview);
  if (tool === "tool_call") return stepLabel(String(args?.name ?? args?.tool_name ?? "app"), args?.arguments ?? {}, preview);
  if (tool.endsWith("use_app")) return args?.app ? `${short(args.app, 30)}: ${short(toolName(String(args.tool ?? ""), String(args.app)), 40)}` : "Used an app";
  if (tool.endsWith("artifact")) return ({ show: `Made ${short(args?.title, 50) || "an artifact"}`, edit: "Changed an artifact", list: "Looked at your artifacts", read: "Opened an artifact", look: "Checked how it looks" } as Record<string, string>)[args?.action] ?? "Worked on an artifact";
  if (tool.includes("koup") && tool.endsWith("messages")) return args?.action === "answer" ? "Passed the answer on" : args?.action === "list" ? "Looked at messages" : args?.to ? `Wrote to ${short(args.to, 40)}` : "Sent a message";
  if (tool.endsWith("add_app")) return "Asked to add an app";
  if (tool.includes("koup") && tool.endsWith("apps")) return "Looked at your apps";
  if (tool.startsWith("tool_")) return "Looked up a tool";
  const names: Record<string, string> = {
    terminal: `Ran ${short(args?.command) || detail || "a command"}`, process_manage: "Checked a running command", execute_code: "Ran code",
    read_file: `Read ${short(args?.path) || detail || "a file"}`, write_file: `Wrote ${short(args?.path) || detail || "a file"}`,
    patch: `Edited ${short(args?.path) || "a file"}`, search_files: "Searched files", web_search: `Searched the web: ${short(args?.query) || detail}`,
    web_extract: "Read a web page", memory: "Updated memory", session_search: "Searched past chats", skill_view: `Opened a skill: ${short(args?.name) || detail}`,
    skills_list: "Looked at skills", skill_manage: "Updated a skill", todo: "Updated the plan", todo_write: "Updated the plan",
    delegate_task: "Sent work to helpers", vision_analyze: "Looked at an image", image_generate: "Made an image",
  };
  if (tool.startsWith("cronjob")) return ({ create: "Created a schedule", list: "Looked at schedules", remove: "Removed a schedule" } as Record<string, string>)[args?.action ?? preview] ?? "Changed a schedule";
  return names[tool] ?? short(tool.replace(/^mcp_+/, "").replaceAll("_", " "));
}

const parse = (value: unknown) => { if (typeof value !== "string") return value ?? {}; try { return JSON.parse(value); } catch { return {}; } };
export function toolFailed(content: unknown) {
  const value = parse(content) as any;
  return Boolean(value?.error) || (typeof value?.exit_code === "number" && value.exit_code !== 0);
}
const textOf = (content: unknown) => typeof content === "string" ? content
  : Array.isArray(content) ? content.map((part: any) => part.text ?? "").join("") : "";

/** Turns Hermes's stored messages plus Koup's own notes into what the chat shows. */
export function buildItems(messages: any[], notes: Note[]): Item[] {
  const items: Item[] = [];
  let answer: Extract<Item, { type: "assistant" }> | null = null, pictures: string[] = [];
  const showPictures = () => {
    if (answer) { answer.text = withPictures(answer.text); const missing = pictures.filter((path) => !answer!.text.includes(path)); answer.text = [answer.text, ...missing.map((path) => `\`${path}\``)].filter(Boolean).join("\n\n"); }
    pictures = [];
  };
  for (const message of messages) {
    const at = Math.round(message.timestamp * 1000), content = textOf(message.content);
    if (message.role === "user") {
      showPictures(); answer = null;
      // Hermes stores finished background work as a user message. The person did not write it.
      if (/^\[(ASYNC DELEGATION|IMPORTANT: Background process)/.test(content)) continue;
      items.push({ id: `m${message.id}`, type: "user", ...readInput(content), at });
    } else if (message.role === "assistant") {
      if (!answer) items.push(answer = { id: `m${message.id}`, type: "assistant", text: "", steps: [], artifacts: [], at });
      if (content.trim()) answer.text = [answer.text, content.trim()].filter(Boolean).join("\n\n");
      for (const call of message.tool_calls ?? []) {
        const name = call.function?.name ?? "tool", args = parse(call.function?.arguments) as any;
        // Hermes can put several calls inside one "tool_call".
        const inner: any[] = name === "tool_call" && Array.isArray(args.calls) ? args.calls : [{ name, arguments: args }];
        inner.forEach((item, index) => answer!.steps.push({ id: index ? `${call.id}.${index}` : call.id, tool: item.name, label: stepLabel(String(item.name), parse(item.arguments)), done: true, failed: false }));
      }
    } else if (message.role === "tool" && answer) {
      const step = answer.steps.find((item) => item.id === message.tool_call_id);
      if (step) step.failed = toolFailed(content);
      // A picture the bot made is always shown, also when the bot does not name it.
      if (!toolFailed(content) && answer.steps.some((item) => (item.id === message.tool_call_id || item.id.startsWith(`${message.tool_call_id}.`)) && item.tool === "image_generate")) pictures.push(...madePictures(content));
      // Only the artifact tool's own answers count, because a search in old chats can also contain the mark.
      if (answer.steps.some((item) => (item.id === message.tool_call_id || item.id.startsWith(`${message.tool_call_id}.`)) && item.tool.endsWith("artifact")))
        for (const ref of findArtifacts(content)) answer.artifacts = [...answer.artifacts.filter((item) => item.id !== ref.id), ref];
    }
  }
  showPictures();
  for (const note of notes) {
    const item: Item = { id: note.id, type: "note", kind: note.kind, data: JSON.parse(note.data), at: note.created_at };
    // What a bot wrote to others belongs to the answer in which it did so, so it stands above it.
    if (note.kind === "talk" && !JSON.parse(note.data).heard) {
      const last = items.findLastIndex((other) => other.at <= note.created_at);
      items.splice(items[last]?.type === "assistant" ? last : last + 1, 0, item);
      continue;
    }
    const next = items.findIndex((other) => other.at > note.created_at && other.type !== "assistant");
    if (next < 0) items.push(item); else items.splice(next, 0, item);
  }
  return items;
}
