import type { WorkflowDraft, WorkflowHistory, WorkflowList, WorkflowPreview } from '@koup-agents/contracts';
import {
  composeInstructions, headOf, historyMatches, ownItems, previewMatches, publishDraft, removeDraft, restoreDraft, stepsFrom, workflowPhrase,
  LIMITS, type WorkflowScope,
} from './chatWorkflows';

/* Editor state for one signed-in Owner. Every server reply carries the request
 * number it answers. Replies for an older request, another scope, another
 * phrase or a changed draft are ignored, so a slow response can never confirm
 * or overwrite newer work. The original chat note is never part of this state. */
export type WorkflowChange = null | { kind: 'restore'; version: number } | { kind: 'remove' };
type Busy = 'history' | 'preview' | 'publish';
export interface WorkflowState {
  userId: string;
  scope: WorkflowScope | undefined;
  list: WorkflowList | null;
  listing: number | null;
  phrase: string;
  steps: string[];
  wanted: string | null;
  history: WorkflowHistory | null;
  dirty: boolean;
  change: WorkflowChange;
  preview: WorkflowPreview | null;
  reviewed: boolean;
  seq: number;
  pending: null | { kind: Busy; seq: number };
  error: string | null;
  notice: null | { tone: 'ok' | 'warn'; text: string };
}

export type WorkflowAction =
  | { type: 'scope'; scope: WorkflowScope }
  | { type: 'list'; seq: number }
  | { type: 'listed'; seq: number; scope: WorkflowScope; list: WorkflowList }
  | { type: 'listFailed'; seq: number; message: string }
  | { type: 'phrase'; phrase: string }
  | { type: 'fill'; phrase: string; steps: string[] }
  | { type: 'select'; phrase: string }
  | { type: 'steps'; steps: string[] }
  | { type: 'start'; kind: Busy; seq: number; phrase?: string }
  | { type: 'loaded'; seq: number; history: WorkflowHistory }
  | { type: 'restore'; version: number }
  | { type: 'remove' }
  | { type: 'discard' }
  | { type: 'previewed'; seq: number; preview: WorkflowPreview }
  | { type: 'reviewed'; value: boolean }
  | { type: 'published'; seq: number; history: WorkflowHistory }
  | { type: 'conflict'; seq: number }
  | { type: 'failed'; seq: number; message: string };

export const initialWorkflow = (userId: string): WorkflowState => ({
  userId, scope: undefined, list: null, listing: null, phrase: '', steps: [''], wanted: null, history: null, dirty: false, change: null,
  preview: null, reviewed: false, seq: 0, pending: null, error: null, notice: null,
});

/** The canonical phrase typed now, or null if it cannot name a workflow. */
export const phraseKey = (s: WorkflowState) => workflowPhrase(s.phrase);

/** The loaded history answers the current user, scope and typed phrase. */
export const selected = (s: WorkflowState) => {
  const key = phraseKey(s);
  return key !== null && key === s.wanted && historyMatches(s.history, s.userId, s.scope, key);
};

/** Why the Owner's edits cannot be reviewed yet, or null. */
export function draftProblem(s: WorkflowState): string | null {
  if (!s.history || !selected(s) || s.change || !s.dirty) return null;
  const composed = composeInstructions(s.steps);
  if (!composed.ok) return composed.reason;
  const own = s.list && s.scope !== undefined ? ownItems(s.list, s.scope) : [];
  if (headOf(s.history).instructions === null && own.length >= LIMITS.scope && !own.some(i => i.phrase === s.history!.target.phrase)) {
    return `This scope already has ${LIMITS.scope} workflows. Remove one first.`;
  }
  return null;
}

/** The change the Owner would make now, or null when nothing differs from the approved state. */
export function currentDraft(s: WorkflowState): WorkflowDraft | null {
  if (!s.history || !selected(s)) return null;
  const head = headOf(s.history);
  if (s.change?.kind === 'remove') return head.instructions === null ? null : removeDraft(s.history);
  if (s.change?.kind === 'restore') return restoreDraft(s.history, s.change.version);
  if (!s.dirty || draftProblem(s)) return null;
  const composed = composeInstructions(s.steps);
  return composed.ok && composed.instructions !== head.instructions ? publishDraft(s.history, composed.instructions) : null;
}

export const canConfirm = (s: WorkflowState) => !s.pending && s.reviewed && previewMatches(s.preview, currentDraft(s));

const clearReview = { preview: null, reviewed: false } as const;
const answers = (s: WorkflowState, seq: number, kind?: Busy) => !!s.pending && s.pending.seq === seq && (!kind || s.pending.kind === kind);
const locked = (s: WorkflowState) => s.pending?.kind === 'publish';
/** Editing abandons an in-flight preview or history read; never a write. */
const release = (s: WorkflowState) => s.pending && s.pending.kind !== 'publish' ? null : s.pending;
/** Steps the editor starts from: the scope's own version, else what applies now. */
const approvedSteps = (h: WorkflowHistory) => stepsFrom(headOf(h).instructions ?? h.effective?.instructions);

/** Leave the selected workflow whenever the typed phrase names a different one. */
function retarget(s: WorkflowState, phrase: string): WorkflowState {
  if (workflowPhrase(phrase) === s.wanted) return { ...s, phrase };
  return { ...s, phrase, wanted: null, history: null, change: null, ...clearReview, pending: release(s), notice: null, error: null,
    dirty: s.dirty || s.steps.some(x => x.trim() !== '') };
}

export function workflowReducer(s: WorkflowState, a: WorkflowAction): WorkflowState {
  switch (a.type) {
    case 'scope':
      if (locked(s) || s.scope === a.scope) return s;
      // Keep what the Owner typed. Everything tied to the previous scope is dropped.
      return { ...initialWorkflow(s.userId), scope: a.scope, seq: s.seq, phrase: s.phrase, steps: s.steps,
        dirty: s.dirty || s.steps.some(x => x.trim() !== '') };
    case 'list':
      return { ...s, seq: Math.max(s.seq, a.seq), listing: a.seq };
    case 'listed':
      if (s.listing !== a.seq || a.scope !== s.scope) return s;
      return { ...s, list: a.list, listing: null };
    case 'listFailed':
      if (s.listing !== a.seq) return s;
      return { ...s, listing: null, error: a.message };
    case 'phrase':
      if (locked(s)) return s;
      return retarget(s, a.phrase);
    case 'fill':
      if (locked(s)) return s;
      return { ...retarget(s, a.phrase), steps: a.steps.length ? [...a.steps] : [''], dirty: true, change: null, ...clearReview };
    case 'select':
      if (locked(s)) return s;
      return { ...s, phrase: a.phrase, steps: [''], dirty: false, wanted: null, history: null, change: null, ...clearReview,
        pending: release(s), notice: null, error: null };
    case 'steps':
      if (locked(s)) return s;
      return { ...s, steps: a.steps.length ? [...a.steps] : [''], dirty: true, change: null, ...clearReview, notice: null, pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'start':
      if (s.pending) return s; // one request at a time; never a double write
      if (a.kind === 'history') {
        if (s.scope === undefined || !a.phrase || a.phrase !== phraseKey(s)) return s;
        const same = a.phrase === s.wanted;
        return { ...s, seq: Math.max(s.seq, a.seq), pending: { kind: 'history', seq: a.seq }, wanted: a.phrase, error: null,
          ...(same ? {} : { history: null, change: null, ...clearReview }) };
      }
      return { ...s, seq: Math.max(s.seq, a.seq), pending: { kind: a.kind, seq: a.seq }, error: null, notice: null };
    case 'loaded': {
      if (!answers(s, a.seq, 'history') || !historyMatches(a.history, s.userId, s.scope, s.wanted) || a.history.target.phrase !== phraseKey(s)) return s;
      const keep = s.dirty || s.change !== null;
      const next = { ...s, history: a.history, pending: null, steps: keep ? s.steps : approvedSteps(a.history) };
      return previewMatches(s.preview, currentDraft(next)) ? next : { ...next, ...clearReview };
    }
    case 'restore':
      if (locked(s)) return s;
      return { ...s, change: { kind: 'restore', version: a.version }, ...clearReview, notice: null, pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'remove':
      if (locked(s)) return s;
      return { ...s, change: { kind: 'remove' }, ...clearReview, notice: null, pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'discard':
      if (locked(s)) return s;
      return { ...s, steps: s.history ? approvedSteps(s.history) : [''], dirty: false, change: null, ...clearReview, error: null,
        pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'previewed':
      if (!answers(s, a.seq, 'preview')) return s;
      if (!previewMatches(a.preview, currentDraft(s))) return { ...s, pending: null, ...clearReview, error: 'The review no longer matches your edits. Review again.' };
      return { ...s, pending: null, preview: a.preview, reviewed: false };
    case 'reviewed':
      return s.preview ? { ...s, reviewed: a.value } : s;
    case 'published': {
      if (!answers(s, a.seq, 'publish') || !historyMatches(a.history, s.userId, s.scope, s.wanted)) return s;
      const head = headOf(a.history);
      const text = s.change?.kind === 'remove' ? `Removed “${a.history.target.phrase}”. Saved as v${head.version}.`
        : s.change?.kind === 'restore' ? `Restored v${s.change.version} as v${head.version}.` : `Published v${head.version} of “${a.history.target.phrase}”.`;
      return { ...s, history: a.history, steps: approvedSteps(a.history), dirty: false, change: null, ...clearReview, pending: null, notice: { tone: 'ok', text } };
    }
    case 'conflict':
      if (!answers(s, a.seq)) return s;
      return { ...s, ...clearReview, pending: null, notice: { tone: 'warn', text: 'This workflow changed since you opened it. The latest version is loading. Review your change again.' } };
    case 'failed':
      if (!answers(s, a.seq)) return s;
      return { ...s, pending: null, ...(s.pending?.kind === 'history' ? {} : clearReview), error: a.message };
  }
}
