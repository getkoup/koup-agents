import { separatesDmLeads, type ChatTask, type Message } from '@koup-agents/contracts';

// Keep at most one unsaved command in this tab. Only an opaque id travels in the URL.
let pending: { id: string; user: string; text: string; expires: number } | undefined;

export function stageCoaching(user: string, text: string): string {
  const id = crypto.randomUUID();
  pending = { id, user, text, expires: Date.now() + 60_000 };
  return id;
}

export function readCoaching(user: string, id: string | null): string {
  return pending && pending.id === id && pending.user === user && pending.expires > Date.now() ? pending.text : '';
}

export function clearCoaching(id: string | null) {
  if (pending?.id === id) pending = undefined;
}

export type CoachingTab = 'chat' | 'personal' | 'team';

// Only seed from a deliberate correction, never from assistant prose, the
// composer, or the saved private instructions. Editors own their drafts after
// the first visit so switching tabs can't replace an edit.
export function answerDraft(question?: string, unsent?: string) {
  const applied = question && separatesDmLeads(question) ? question.trim() : '';
  return {
    applied, correction:unsent ?? applied, tab:'chat' as CoachingTab,
    personal:undefined as string | undefined, team:undefined as string | undefined,
  };
}

// A tab is seeded once, on its first visit. A seed is either the new manual
// correction or wording the user picked in the review, never anything else.
export function visitCoachingTab(draft: ReturnType<typeof answerDraft>, tab: CoachingTab, seed?: string) {
  if (tab === 'chat' || draft[tab] !== undefined) return { ...draft, tab };
  return { ...draft, tab, [tab]:(seed ?? draft.correction).trim() };
}

// The task hint only selects which answers get the review label. It must match
// the delivered message exactly. The coaching endpoint stays the authority.
export function revisedAnswers(messages: Message[], tasks: ChatTask[]) {
  const hinted = new Map(tasks.filter(t => t.revised === true && t.runId).map(t => [t.cardId, t.runId]));
  return new Set(messages.filter(m => m.role === 'assistant' && !!m.cardId && !!m.runId
    && hinted.get(m.cardId) === m.runId).map(m => m.id));
}

export type Lesson = { correction: string };

// Only a well-formed lesson with the user's own correction opens the review.
// Model-written wording is never offered here: a reusable change the agent
// suggests goes to the Owner as a learning proposal (Settings, Learning inbox).
// Any other field the server sends is ignored.
export function verifiedLesson(context: unknown): Lesson | null {
  const lesson = (context as { lesson?: unknown } | null)?.lesson as Record<string, unknown> | undefined;
  if (!lesson || typeof lesson !== 'object' || typeof lesson.correction !== 'string') return null;
  const correction = lesson.correction.trim();
  return correction ? { correction } : null;
}

export type ReviewSource = 'correction';
export type ReviewDraft = { key: string; source: ReviewSource | null; text: string };

// The wording starts as the user's actual correction.
export function reviewDraft(lesson: Lesson, kept?: ReviewDraft): ReviewDraft {
  const key = JSON.stringify([lesson.correction]);
  if (kept?.key === key) return kept;
  return { key, source:'correction', text:lesson.correction };
}

// Picking the correction again restores untouched wording but keeps the user's own edits.
export function chooseReviewSource(lesson: Lesson, draft: ReviewDraft, source: ReviewSource): ReviewDraft {
  const untouched = !draft.text.trim() || draft.text === lesson.correction;
  return { ...draft, source, text:untouched ? lesson.correction : draft.text };
}
