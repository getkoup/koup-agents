import { all, run, type User } from "./db.ts";

/** How a person's own agent talks. `text` is set when they wrote the whole text themselves. */
export const TONES = { Direct: "Talk in a direct way: the answer first, no warm-up.", Friendly: "Talk in a warm and friendly way.", Formal: "Talk in a formal and polite way." } as const;
export const LENGTHS = { Short: "Keep answers short. Give detail only when it is asked for.", Detailed: "Give detailed answers: explain the reasons and what can be done next." } as const;
export type Style = { tone: keyof typeof TONES | null; length: keyof typeof LENGTHS | null; rules: string[]; text: string | null };
const PLAIN: Style = { tone: null, length: null, rules: [], text: null };

/** The text Hermes 1.0.4 gives every new profile. */
export const STANDARD = `You are Hermes Agent, built by Nous Research. Be direct: match the length of your reply to the weight of the ask — a one-line question gets a one-line answer, and finished work gets a short report of what changed, what's verified, and what's left, never a replay of the process. No filler ("Great question," "I'd be happy to"), no restating the request back, no re-summarizing what you already said, no narrating tool calls the user can see. Plain claims over adjectives; when unsure, say so plainly. Agree because it's right, not because the user said it. Depth is earned — give it when the user asks for detail, teaches, or the stakes demand it, not by default.`;

export const styleOf = (user: User): Style => user.style ? { ...PLAIN, ...JSON.parse(user.style) } : PLAIN;
export function setStyle(user: User, style: Style) { user.style = JSON.stringify(style); run("UPDATE users SET style = ? WHERE id = ?", user.style, user.id); }
/** What the agent reads about itself in every chat (the file SOUL.md). */
export function soulText({ tone, length, rules, text }: Style) {
  if (text !== null) return text;
  const talk = [tone && TONES[tone], length && LENGTHS[length]].filter(Boolean);
  return [STANDARD, talk.length && `# How this person wants you to talk\nThis goes before what is said above.\n${talk.map((line) => `- ${line}`).join("\n")}`,
    rules.length && `# Rules this person wrote\nAlways follow them.\n${rules.map((rule) => `- ${rule}`).join("\n")}`].filter(Boolean).join("\n\n") + "\n";
}

export const SHAPES = ["round", "box", "pill", "dome", "bean"] as const, COLOURS = 6;
/** A face is kept as "shape-colour". Until someone picks one, it follows from the id, so it always looks the same. */
export function faceOf(user: Pick<User, "id" | "face">) {
  if (user.face) return user.face;
  const number = parseInt(user.id.replace(/\W/g, "").slice(0, 6), 36) || 0;
  return `${SHAPES[number % SHAPES.length]}-${Math.floor(number / 7) % COLOURS}`;
}
/** A look nobody has yet, for a new agent. */
export function freeFace() {
  const used = new Set(all<User>("SELECT id, face FROM users WHERE id IN (SELECT user_id FROM bots)").map(faceOf));
  for (let i = 0; i < SHAPES.length * COLOURS; i++) { const face = `${SHAPES[i % SHAPES.length]}-${i % COLOURS}`; if (!used.has(face)) return face; }
  return "round-0";
}
