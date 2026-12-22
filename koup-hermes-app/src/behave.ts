import { all, run, type User } from "./db.ts";

/** How a person's own agent talks. `text` is set when they wrote the whole text themselves. */
export const TONES = { Direct: "Talk in a direct way: the answer first, no warm-up.", Friendly: "Talk in a warm and friendly way.", Formal: "Talk in a formal and polite way.", Playful: "Talk in a light and playful way, and stay clear." } as const;
export const LENGTHS = { Short: "Keep answers short. Give detail only when it is asked for.", Detailed: "Give detailed answers: explain the reasons and what can be done next." } as const;
export type Style = { tone: keyof typeof TONES | null; length: keyof typeof LENGTHS | null; rules: string[]; /** What it does only after a person said yes. */ asks: string[]; text: string | null };
const PLAIN: Style = { tone: null, length: null, rules: [], asks: [], text: null };

/** The text Hermes 1.0.4 gives every new profile. */
export const STANDARD = `You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler ("Great question," "I'd be happy to"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default.`;

export const styleOf = (user: User): Style => user.style ? { ...PLAIN, ...JSON.parse(user.style) } : PLAIN;
export function setStyle(user: User, style: Style) { user.style = JSON.stringify(style); run("UPDATE users SET style = ? WHERE id = ?", user.style, user.id); }
/** How it talks, its rules and what it asks before. The same for a person's own agent and for one that several people use. */
export function styleText({ tone, length, rules, asks }: Style) {
  const talk = [tone && TONES[tone], length && LENGTHS[length]].filter(Boolean), list = (lines: readonly (string | null)[]) => lines.map((line) => `- ${line}`).join("\n");
  return [talk.length && `# How you talk\nThis goes before what is said above.\n${list(talk as string[])}`, rules.length && `# Your rules\nAlways follow them.\n${list(rules)}`,
    asks.length && `# Always ask a person before\nSay what you want to do and wait for their yes. In a scheduled run nobody can answer, so leave it and say what you wanted to do.\n${list(asks)}`].filter(Boolean).join("\n\n");
}
/** What the agent reads about itself in every chat (the file SOUL.md). */
export const soulText = (style: Style) => style.text ?? `${[STANDARD, styleText(style)].filter(Boolean).join("\n\n")}\n`;

export const SHAPES = ["round", "box", "pill", "dome", "bean"] as const, COLOURS = 8;
/** The first colours. A look nobody picked uses only these, so it never changes when colours are added. */
const FIRST = 6;
/** A face is kept as "shape-colour". Until someone picks one, it follows from the id, so it always looks the same. */
export function faceOf(user: Pick<User, "id" | "face">) {
  if (user.face) return user.face;
  const number = parseInt(user.id.replace(/\W/g, "").slice(0, 6), 36) || 0;
  return `${SHAPES[number % SHAPES.length]}-${Math.floor(number / 7) % FIRST}`;
}
/** A look nobody has yet, for a new agent. */
export function freeFace() {
  const used = new Set(all<User>("SELECT id, face FROM users WHERE id IN (SELECT user_id FROM bots)").map(faceOf));
  for (let i = 0; i < SHAPES.length * FIRST; i++) { const face = `${SHAPES[i % SHAPES.length]}-${i % FIRST}`; if (!used.has(face)) return face; }
  return "round-0";
}
