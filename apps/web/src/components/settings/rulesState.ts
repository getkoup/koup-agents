import type { ReportingRule, ReportingRuleDraft, ReportingRuleHistory, ReportingRulePreview } from '@koup-agents/contracts';
import {
  approvedRule, DEFAULT_REPORTING_RULE, draftKey, headOf, historyMatches, previewMatches, publishDraft, restoreDraft, sameRule, type RuleScope,
} from './reportingRules';

/* Editor state for one signed-in Owner. Every server reply carries the request
 * number it answers; replies for an older request, another scope or a changed
 * draft are ignored so a slow response can never confirm or overwrite newer work. */
export interface RulesState {
  userId: string;
  scope: RuleScope | undefined;
  history: ReportingRuleHistory | null;
  rule: ReportingRule;
  dirty: boolean;
  restore: number | null;
  preview: ReportingRulePreview | null;
  reviewed: boolean;
  seq: number;
  pending: null | { kind: 'load' | 'preview' | 'publish'; seq: number };
  error: string | null;
  notice: null | { tone: 'ok' | 'warn'; text: string };
}

export type RulesAction =
  | { type: 'scope'; scope: RuleScope }
  | { type: 'start'; kind: 'load' | 'preview' | 'publish'; seq: number }
  | { type: 'loaded'; seq: number; history: ReportingRuleHistory }
  | { type: 'edit'; rule: ReportingRule }
  | { type: 'restore'; version: number }
  | { type: 'discard' }
  | { type: 'previewed'; seq: number; preview: ReportingRulePreview }
  | { type: 'reviewed'; value: boolean }
  | { type: 'published'; seq: number; history: ReportingRuleHistory }
  | { type: 'conflict'; seq: number }
  | { type: 'failed'; seq: number; message: string };

export const initialRules = (userId: string): RulesState => ({
  userId, scope: undefined, history: null, rule: { ...DEFAULT_REPORTING_RULE }, dirty: false, restore: null,
  preview: null, reviewed: false, seq: 0, pending: null, error: null, notice: null,
});

/** The change the Owner would make now, or null when nothing differs from the approved state. */
export function currentDraft(s: RulesState): ReportingRuleDraft | null {
  if (!s.history || !historyMatches(s.history, s.userId, s.scope)) return null;
  if (s.restore !== null) return restoreDraft(s.history, s.restore);
  const head = headOf(s.history).rule;
  if (!s.dirty || (head && sameRule(head, s.rule))) return null;
  return publishDraft(s.history, s.rule);
}

export const canConfirm = (s: RulesState) => !s.pending && s.reviewed && previewMatches(s.preview, currentDraft(s));

const clearReview = { preview: null, reviewed: false } as const;
const answers = (s: RulesState, seq: number, kind?: 'load' | 'preview' | 'publish') => !!s.pending && s.pending.seq === seq && (!kind || s.pending.kind === kind);

export function rulesReducer(s: RulesState, a: RulesAction): RulesState {
  switch (a.type) {
    case 'scope':
      if (s.scope === a.scope) return s;
      return { ...initialRules(s.userId), scope: a.scope, seq: s.seq };
    case 'start':
      if (s.pending && (a.kind !== 'load' || s.pending.kind === 'publish')) return s; // one request at a time; never a double write
      return { ...s, seq: Math.max(s.seq, a.seq), pending: { kind: a.kind, seq: a.seq }, error: null, notice: a.kind === 'load' ? s.notice : null };
    case 'loaded': {
      if (!answers(s, a.seq, 'load') || !historyMatches(a.history, s.userId, s.scope)) return s;
      const keep = s.dirty || s.restore !== null;
      const next = { ...s, history: a.history, pending: null, rule: keep ? s.rule : approvedRule(a.history) };
      // A preview stays only while it still matches the reloaded versions.
      return previewMatches(s.preview, currentDraft(next)) ? next : { ...next, ...clearReview };
    }
    case 'edit':
      if (s.pending?.kind === 'publish') return s;
      return { ...s, rule: { ...a.rule }, dirty: true, restore: null, ...clearReview, notice: null, pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'restore':
      if (s.pending?.kind === 'publish') return s;
      return { ...s, restore: a.version, ...clearReview, notice: null, pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'discard':
      if (s.pending?.kind === 'publish') return s;
      return { ...s, rule: s.history ? approvedRule(s.history) : { ...DEFAULT_REPORTING_RULE }, dirty: false, restore: null, ...clearReview, error: null,
        pending: s.pending?.kind === 'preview' ? null : s.pending };
    case 'previewed':
      if (!answers(s, a.seq, 'preview')) return s;
      if (!previewMatches(a.preview, currentDraft(s))) return { ...s, pending: null, ...clearReview, error: 'The review no longer matches your choices. Review again.' };
      return { ...s, pending: null, preview: a.preview, reviewed: false };
    case 'reviewed':
      return s.preview ? { ...s, reviewed: a.value } : s;
    case 'published':
      if (!answers(s, a.seq, 'publish') || !historyMatches(a.history, s.userId, s.scope)) return s;
      return { ...s, history: a.history, rule: approvedRule(a.history), dirty: false, restore: null, ...clearReview, pending: null,
        notice: { tone: 'ok', text: `Published v${headOf(a.history).version}.` } };
    case 'conflict':
      if (!answers(s, a.seq)) return s;
      return { ...s, ...clearReview, pending: null, notice: { tone: 'warn', text: 'These settings changed since you opened them. The latest version is loaded. Review your change again.' } };
    case 'failed':
      if (!answers(s, a.seq)) return s;
      return { ...s, pending: null, ...(s.pending?.kind === 'load' ? {} : clearReview), error: a.message };
  }
}

export const draftIdentity = (s: RulesState) => { const d = currentDraft(s); return d ? draftKey(d) : null; };
