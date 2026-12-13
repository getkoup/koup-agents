import {
  DEFAULT_REPORTING_RULE, type EffectiveReportingRule, type ReportingRule, type ReportingRuleDraft, type ReportingRuleHistory,
  type ReportingRulePreview, type ReportingRuleRevision, type SessionInfo,
} from '@koup-agents/contracts';

/** Only the signed-in, active Owner with the kill switch manages shared reporting defaults. Never during View as. */
export function canManageReportingRules(session: Pick<SessionInfo, 'user' | 'viewingAs'>): boolean {
  const u = session.user;
  return u.active && u.role === 'owner' && u.canKillSwitch && !session.viewingAs;
}

/** null explicitly selects the agency scope. undefined means the Owner has not chosen yet. */
export type RuleScope = string | null;
export const scopeParam = (scope: RuleScope) => scope ?? 'agency';

export const ORDER_LABEL: Record<ReportingRule['order'], string> = {
  as_asked: 'As asked', booking_value_first: 'Booking value first', collections_first: 'Collections first',
};
export const SOURCE_LABEL: Record<EffectiveReportingRule['source'], string> = {
  default: 'Neutral default', agency: 'Agency default', client: 'Client override',
};

export const chooseOrder = (rule: ReportingRule, order: ReportingRule['order']): ReportingRule =>
  ({ ...rule, order, includeCollections: order === 'collections_first' || rule.includeCollections });

export const sameRule = (a: ReportingRule | null | undefined, b: ReportingRule | null | undefined) =>
  !!a && !!b && a.order === b.order && a.includeCollections === b.includeCollections && a.separateDm === b.separateDm;

export function describeRule(rule: ReportingRule | null, scope: RuleScope): string {
  if (!rule) return scope ? 'No override. Inherits the agency default.' : 'No agency default. Uses the neutral default.';
  const parts = [ORDER_LABEL[rule.order]];
  parts.push(rule.includeCollections ? 'Square collections separately when permitted' : 'Collections only on request');
  parts.push(rule.separateDm ? 'DM bookings broken out' : 'DM bookings in the total');
  return parts.join(' · ');
}

/** The selected scope's own current head. Version 0 has no rule. */
export const headOf = (history: ReportingRuleHistory) => history.revisions[0] ?? { version: 0, rule: null };

/** Editor values start from the scope's own rule, else what currently applies. */
export const approvedRule = (history: ReportingRuleHistory): ReportingRule => ({ ...(headOf(history).rule ?? history.effective.rule) });

export function publishDraft(history: ReportingRuleHistory, rule: ReportingRule): ReportingRuleDraft {
  return { target: { ...history.target }, change: { kind: 'publish', rule: { order: rule.order, includeCollections: rule.includeCollections, separateDm: rule.separateDm } } };
}
export function restoreDraft(history: ReportingRuleHistory, version: number): ReportingRuleDraft {
  return { target: { ...history.target }, change: { kind: 'restore', version } };
}

/** Stable identity for a draft, including both server versions and the signed-in user. */
export function draftKey(d: ReportingRuleDraft): string {
  const t = d.target;
  const c = d.change.kind === 'publish'
    ? ['publish', d.change.rule.order, d.change.rule.includeCollections, d.change.rule.separateDm]
    : ['restore', d.change.version];
  return JSON.stringify([t.expectedUserId, t.clientId, t.agencyVersion, t.clientVersion, ...c]);
}

/** A confirmation is valid only for the exact draft the server previewed. */
export const previewMatches = (preview: ReportingRulePreview | null, draft: ReportingRuleDraft | null) =>
  !!preview && !!draft && preview.synthetic === true && !!preview.confirmation && draftKey(preview.draft) === draftKey(draft);

/** A history belongs to the editor only when it answers the scope and identity currently selected. */
export const historyMatches = (h: ReportingRuleHistory | null, userId: string, scope: RuleScope | undefined) =>
  !!h && scope !== undefined && h.target.expectedUserId === userId && h.target.clientId === scope;

export function revisionNote(r: ReportingRuleRevision, scope: RuleScope): string {
  if (r.version === 0) return scope ? 'Original. Inherits the agency default.' : 'Original. Neutral default.';
  if (r.restoredVersion !== null) return `Restored v${r.restoredVersion}. ${describeRule(r.rule, scope)}`;
  return describeRule(r.rule, scope);
}

export function changeSummary(d: ReportingRuleDraft): string {
  if (d.change.kind === 'publish') return 'Publish ' + describeRule(d.change.rule, d.target.clientId);
  if (d.change.version === 0) return d.target.clientId ? 'Reset to v0 so this client inherits the agency default' : 'Reset to v0, the neutral default';
  return `Restore v${d.change.version} as a new version`;
}

/* ------------------------------------------------------------------ Local suggestion
 * Recognizes only short, explicit instructions for the three controls. Anything
 * else, including negation or conflicting order, needs a manual choice. Text
 * never leaves this function and no scope is inferred. */
export type RuleSuggestion =
  | { status: 'suggested'; changes: Partial<ReportingRule>; labels: string[] }
  | { status: 'review'; reason: string };

const LIMIT = 400;
const lead = String.raw`(?:please\s+)?(?:always\s+)?`;
const patterns: { re: RegExp; change: Partial<ReportingRule>; label: string }[] = [
  { re: new RegExp(String.raw`^${lead}(?:(?:show|put|list)\s+(?:the\s+)?booking\s+value\s+first|(?:lead|start)\s+with\s+(?:the\s+)?booking\s+value)$`),
    change: { order: 'booking_value_first' }, label: 'Booking value first' },
  { re: new RegExp(String.raw`^${lead}(?:(?:show|put|list)\s+(?:the\s+)?square\s+collections\s+first|(?:lead|start)\s+with\s+(?:the\s+)?square\s+collections)$`),
    change: { order: 'collections_first', includeCollections: true }, label: 'Collections first' },
  { re: new RegExp(String.raw`^${lead}(?:(?:show|list|add|include)\s+)?(?:the\s+)?square\s+collections\s+separately$`),
    change: { includeCollections: true }, label: 'Square collections separately' },
  { re: new RegExp(String.raw`^${lead}(?:(?:break|split)\s+out|separate)\s+(?:the\s+)?dm\s+bookings$|^${lead}(?:show|list)\s+(?:the\s+)?dm\s+bookings\s+separately$`),
    change: { separateDm: true }, label: 'Break out DM bookings' },
];

export function suggestReportingRule(text: string): RuleSuggestion {
  const input = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!input) return { status: 'review', reason: 'Type what reports should show first, then try again.' };
  if (input.length > LIMIT) return { status: 'review', reason: 'This is too long to map safely. Choose the settings below.' };
  if (/\b(?:not|no|never|don'?t|do not|without|exclude|hide|stop|unless|except|only if|instead)\b|\?/.test(input)) {
    return { status: 'review', reason: 'This includes a condition or exception. Choose the settings below.' };
  }
  const clauses = input.split(/[.;!\n]+|,?\s+and then\s+|,\s*then\s+|\s+then\s+|,\s*and\s+|,/).map(s => s.trim()).filter(Boolean);
  const changes: Partial<ReportingRule> = {};
  const labels: string[] = [];
  for (const clause of clauses) {
    const hit = patterns.find(p => p.re.test(clause));
    if (!hit) return { status: 'review', reason: 'Some of this does not match a reporting setting. Choose the settings below.' };
    if (hit.change.order && changes.order && changes.order !== hit.change.order) {
      return { status: 'review', reason: 'This asks for two different orders. Choose one below.' };
    }
    Object.assign(changes, hit.change);
    if (!labels.includes(hit.label)) labels.push(hit.label);
  }
  return labels.length ? { status: 'suggested', changes, labels }
    : { status: 'review', reason: 'Choose the settings below.' };
}

export const applySuggestion = (rule: ReportingRule, s: RuleSuggestion): ReportingRule =>
  s.status === 'suggested' ? { ...rule, ...s.changes } : rule;

export { DEFAULT_REPORTING_RULE };
