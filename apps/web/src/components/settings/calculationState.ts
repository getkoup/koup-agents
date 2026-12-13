import type { CalculationDraft, CalculationHistory, CalculationList, CalculationPreview } from '@koup-agents/contracts';
import {
  buildRule, calculationName, draftOf, EMPTY_FIELDS, fieldsFrom, headOf, historyMatches, LIMITS, ownItems, previewMatches, sameRule,
  type CalculationScope, type RuleFields,
} from './calculationRules';

/* Owner editor state. Every server reply carries the request number it
 * answers. Replies for an older request, another scope, another name or a
 * changed draft are ignored, so a slow or stale response can never confirm or
 * overwrite newer work. Any change of context or draft clears a pending review.
 * The original chat note is never part of this state. */
export type OwnerChange = null | { kind: 'restore'; version: number } | { kind: 'remove' } | { kind: 'accept'; proposalId: string };
type Busy = 'history' | 'preview' | 'publish' | 'decline';
export interface CalcState {
  userId: string;
  scope: CalculationScope | undefined;
  list: CalculationList | null;
  listing: number | null;
  name: string;
  wanted: string | null;
  history: CalculationHistory | null;
  fields: RuleFields;
  dirty: boolean;
  change: OwnerChange;
  preview: CalculationPreview | null;
  reviewed: boolean;
  seq: number;
  pending: null | { kind: Busy; seq: number };
  error: string | null;
  notice: null | { tone: 'ok' | 'warn'; text: string };
}

export type CalcAction =
  | { type: 'scope'; scope: CalculationScope }
  | { type: 'list'; seq: number }
  | { type: 'listed'; seq: number; scope: CalculationScope; list: CalculationList }
  | { type: 'listFailed'; seq: number; message: string }
  | { type: 'name'; name: string }
  | { type: 'fill'; name: string | null; fields: RuleFields }
  | { type: 'select'; name: string }
  | { type: 'fields'; fields: RuleFields }
  | { type: 'start'; kind: Busy; seq: number; name?: string }
  | { type: 'loaded'; seq: number; history: CalculationHistory }
  | { type: 'restore'; version: number }
  | { type: 'remove' }
  | { type: 'accept'; proposalId: string }
  | { type: 'discard' }
  | { type: 'previewed'; seq: number; preview: CalculationPreview }
  | { type: 'reviewed'; value: boolean }
  | { type: 'unreview' }
  | { type: 'published'; seq: number; history: CalculationHistory }
  | { type: 'declined'; seq: number; proposalId: string }
  | { type: 'conflict'; seq: number }
  | { type: 'failed'; seq: number; message: string };

export const initialCalc = (userId: string): CalcState => ({
  userId, scope: undefined, list: null, listing: null, name: '', wanted: null, history: null, fields: EMPTY_FIELDS, dirty: false, change: null,
  preview: null, reviewed: false, seq: 0, pending: null, error: null, notice: null,
});

export const nameKey = (s: CalcState) => calculationName(s.name);
export const selected = (s: CalcState) => {
  const key = nameKey(s);
  return key !== null && key === s.wanted && historyMatches(s.history, s.userId, s.scope, key);
};

/** Why the Owner's edits cannot be reviewed yet, or null. */
export function draftProblem(s: CalcState): string | null {
  if (!s.history || !selected(s) || s.change || !s.dirty) return null;
  const built = buildRule(s.fields);
  if (!built.ok) return built.reason;
  const own = s.list && s.scope !== undefined ? ownItems(s.list, s.scope) : [];
  if (headOf(s.history).rule === null && own.length >= LIMITS.scope && !own.some(i => i.name === s.history!.target.name)) {
    return `This scope already has ${LIMITS.scope} calculations. Remove one first.`;
  }
  return null;
}

/** The change the Owner would make now, or null when nothing differs from the approved state. */
export function currentDraft(s: CalcState): CalculationDraft | null {
  if (!s.history || !selected(s)) return null;
  const head = headOf(s.history);
  if (s.change?.kind === 'remove') return head.rule === null ? null : draftOf(s.history, { kind: 'remove' });
  if (s.change) return draftOf(s.history, s.change);
  if (!s.dirty || draftProblem(s)) return null;
  const built = buildRule(s.fields);
  return built.ok && !sameRule(built.rule, head.rule) ? draftOf(s.history, { kind: 'publish', rule: built.rule }) : null;
}

export const canConfirm = (s: CalcState) => !s.pending && s.reviewed && previewMatches(s.preview, currentDraft(s), s.history);

const clearReview = { preview: null, reviewed: false } as const;
const answers = (s: CalcState, seq: number, kind?: Busy) => !!s.pending && s.pending.seq === seq && (!kind || s.pending.kind === kind);
const locked = (s: CalcState) => s.pending?.kind === 'publish' || s.pending?.kind === 'decline';
/** Editing abandons an in-flight read or preview, never a write. */
const release = (s: CalcState) => s.pending && !locked(s) ? null : s.pending;
const dropPreview = (s: CalcState) => s.pending?.kind === 'preview' ? null : s.pending;
/** Fields start from the scope's own version, else what applies now. */
const approvedFields = (h: CalculationHistory, base: RuleFields) => fieldsFrom(headOf(h).rule ?? h.effective?.rule, base);

/** Leave the selected calculation whenever the typed name names a different one. */
function retarget(s: CalcState, name: string): CalcState {
  if (calculationName(name) === s.wanted) return { ...s, name };
  return { ...s, name, wanted: null, history: null, change: null, ...clearReview, pending: release(s), notice: null, error: null,
    fields: s.dirty ? s.fields : EMPTY_FIELDS };
}

export function calcReducer(s: CalcState, a: CalcAction): CalcState {
  switch (a.type) {
    case 'scope':
      if (locked(s) || s.scope === a.scope) return s;
      // Loaded definitions and edits can be client specific. Start clean.
      return { ...initialCalc(s.userId), scope: a.scope, seq: s.seq };
    case 'list':
      return { ...s, seq: Math.max(s.seq, a.seq), listing: a.seq };
    case 'listed':
      if (s.listing !== a.seq || a.scope !== s.scope) return s;
      return { ...s, list: a.list, listing: null };
    case 'listFailed':
      if (s.listing !== a.seq) return s;
      return { ...s, listing: null, list: null, error: a.message };
    case 'name':
      if (locked(s)) return s;
      return retarget(s, a.name);
    case 'fill':
      if (locked(s)) return s;
      return { ...(a.name === null ? s : retarget(s, a.name)), fields: a.fields, dirty: true, change: null, ...clearReview, notice: null,
        pending: a.name === null ? dropPreview(s) : release(s) };
    case 'select':
      if (locked(s)) return s;
      return { ...s, name: a.name, fields: EMPTY_FIELDS, dirty: false, wanted: null, history: null, change: null, ...clearReview,
        pending: release(s), notice: null, error: null };
    case 'fields':
      if (locked(s)) return s;
      return { ...s, fields: a.fields, dirty: true, change: null, ...clearReview, notice: null, pending: dropPreview(s) };
    case 'start':
      if (s.pending) return s; // one request at a time; never a double write
      if (a.kind === 'history') {
        if (s.scope === undefined || !a.name || a.name !== nameKey(s)) return s;
        const same = a.name === s.wanted;
        return { ...s, seq: Math.max(s.seq, a.seq), pending: { kind: 'history', seq: a.seq }, wanted: a.name, error: null,
          ...(same ? {} : { history: null, change: null, ...clearReview }) };
      }
      return { ...s, seq: Math.max(s.seq, a.seq), pending: { kind: a.kind, seq: a.seq }, error: null, notice: null };
    case 'loaded': {
      if (!answers(s, a.seq, 'history') || !historyMatches(a.history, s.userId, s.scope, s.wanted) || a.history.target.name !== nameKey(s)) return s;
      const keep = s.dirty || s.change !== null;
      const next = { ...s, history: a.history, pending: null, fields: keep ? s.fields : approvedFields(a.history, s.fields) };
      return previewMatches(s.preview, currentDraft(next), next.history) ? next : { ...next, ...clearReview };
    }
    case 'restore':
      if (locked(s) || !s.history) return s;
      return { ...s, change: { kind: 'restore', version: a.version }, ...clearReview, notice: null, pending: dropPreview(s) };
    case 'remove':
      if (locked(s) || !s.history) return s;
      return { ...s, change: { kind: 'remove' }, ...clearReview, notice: null, pending: dropPreview(s) };
    case 'accept': {
      if (locked(s) || !s.history || !s.list) return s;
      const p = s.list.pending.find(x => x.id === a.proposalId);
      if (!p || p.name !== s.history.target.name) return s;
      return { ...s, change: { kind: 'accept', proposalId: p.id }, fields: fieldsFrom(p.rule, s.fields), ...clearReview, notice: null, pending: dropPreview(s) };
    }
    case 'discard':
      if (locked(s)) return s;
      return { ...s, fields: s.history ? approvedFields(s.history, s.fields) : EMPTY_FIELDS, dirty: false, change: null, ...clearReview, error: null,
        pending: dropPreview(s) };
    case 'previewed':
      if (!answers(s, a.seq, 'preview')) return s;
      if (!previewMatches(a.preview, currentDraft(s), s.history)) {
        return { ...s, pending: null, ...clearReview, error: 'The signed example doesn’t match this change or the current version. Nothing was published. Review again.' };
      }
      return { ...s, pending: null, preview: a.preview, reviewed: false };
    case 'reviewed':
      return s.preview ? { ...s, reviewed: a.value } : s;
    case 'unreview': {
      // Back to editing with the same choices. A restore, reset or acceptance goes back to plain edits.
      if (locked(s)) return s;
      const back = s.change ? { change: null, fields: s.history ? approvedFields(s.history, s.fields) : s.fields, dirty: false } : {};
      return { ...s, ...back, ...clearReview, pending: dropPreview(s) };
    }
    case 'published': {
      if (!answers(s, a.seq, 'publish') || !historyMatches(a.history, s.userId, s.scope, s.wanted)) return s;
      const head = headOf(a.history);
      const n = a.history.target.name;
      const text = s.change?.kind === 'remove' ? (s.scope ? `Reset “${n}”. This client now inherits. Saved as v${head.version}.` : `Removed “${n}”. Saved as v${head.version}.`)
        : s.change?.kind === 'restore' ? `Restored v${s.change.version} as v${head.version}.`
          : s.change?.kind === 'accept' ? `Accepted the proposal. Published v${head.version} of “${n}”.` : `Published v${head.version} of “${n}”.`;
      return { ...s, history: a.history, fields: approvedFields(a.history, s.fields), dirty: false, change: null, ...clearReview, pending: null, notice: { tone: 'ok', text } };
    }
    case 'declined': {
      if (!answers(s, a.seq, 'decline')) return s;
      const list = s.list ? { ...s.list, pending: s.list.pending.filter(p => p.id !== a.proposalId) } : s.list;
      const change = s.change?.kind === 'accept' && s.change.proposalId === a.proposalId ? null : s.change;
      return { ...s, list, change, ...(change === s.change ? {} : clearReview), pending: null, notice: { tone: 'ok', text: 'Declined the proposal. Nothing was published.' } };
    }
    case 'conflict':
      if (!answers(s, a.seq)) return s;
      return { ...s, ...clearReview, pending: null, notice: { tone: 'warn', text: 'This calculation changed since you opened it. The latest version is loading. Review your change again.' } };
    case 'failed':
      if (!answers(s, a.seq)) return s;
      return { ...s, pending: null, ...(s.pending?.kind === 'history' || s.pending?.kind === 'decline' ? {} : clearReview), error: a.message };
  }
}
