import { separatesDmLeads } from '@koup-agents/contracts';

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

export function visitCoachingTab(draft: ReturnType<typeof answerDraft>, tab: CoachingTab) {
  if (tab === 'chat' || draft[tab] !== undefined) return { ...draft, tab };
  return { ...draft, tab, [tab]:draft.correction.trim() };
}
