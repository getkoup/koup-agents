import {
  BOOKING_STATUSES, CALCULATION_HISTORY_LIMIT, CALCULATION_LABELS, CALCULATION_NAME_MAX, CALCULATION_PENDING_LIMIT, CALCULATION_SCOPE_LIMIT, CALCULATION_SOURCES,
  calculationCurrency, calculationExample, calculationName, parseCalculationRule,
  type BookingStatus, type CalculationDraft, type CalculationExample, type CalculationHistory, type CalculationList, type CalculationPreview,
  type CalculationProposal, type CalculationResult, type CalculationRevision, type CalculationRule, type CalculationSelection, type CalculationSource, type CalculationSuggestion,
  type CalculationTarget, type Client, type EffectiveCalculation, type SessionInfo,
} from '@koup-agents/contracts';
import { mentionedClients } from '../chat/clientMatches';
import { canManageReportingRules } from './reportingRules';

/* ------------------------------------------------------------------ Roles
 * Management (list, history, preview, publish, decline) is the active Owner's,
 * never during View as. Other active team members may only send a typed
 * proposal. Nobody acts while viewing as someone else. */
export type CalculationRole = 'owner' | 'member';
export function calculationRole(session: Pick<SessionInfo, 'user' | 'viewingAs'>): CalculationRole | null {
  if (session.viewingAs || !session.user.active || session.user.role === 'system') return null;
  if (canManageReportingRules(session)) return 'owner';
  return session.user.role === 'owner' ? null : 'member';
}

/** null explicitly selects the agency. undefined means nothing is chosen yet. */
export type CalculationScope = string | null;
export const scopeParam = (scope: CalculationScope) => scope ?? 'agency';
export const LIMITS = { name: CALCULATION_NAME_MAX, scope: CALCULATION_SCOPE_LIMIT, history: CALCULATION_HISTORY_LIMIT, pending: CALCULATION_PENDING_LIMIT };

/* ------------------------------------------------------------------ Measures */

export type Metric = CalculationRule['metric'];
export const METRICS = Object.keys(CALCULATION_LABELS) as Metric[];
export type MetricKind = 'sources' | 'statuses' | 'currency' | 'none';
export const metricKind = (m: Metric): MetricKind =>
  m === 'leads' || m === 'cost_per_lead' ? 'sources' : m === 'spend' ? 'none' : m === 'collections' ? 'currency' : 'statuses';

export const SOURCE_LABEL: Record<CalculationSource, string> = { dm: 'DM conversations', website: 'Website leads', form: 'Instant forms' };
export const STATUS_LABEL: Record<BookingStatus, string> = {
  confirmed: 'Confirmed', showed: 'Showed', new: 'New', cancelled: 'Cancelled', noshow: 'No-show', invalid: 'Invalid',
};

/** Plain explanations that match the shared evaluator. They grant nothing. */
export const METRIC_HELP: Record<Metric, { unit: string; about: string; attribution: string }> = {
  leads: { unit: 'Leads', about: 'Adds the Meta-reported leads in the sources you tick. Each ad counts in one source only.', attribution: 'Meta reporting. No GHL matching.' },
  cost_per_lead: { unit: 'Account currency per lead', about: 'All Meta spend divided by the leads in the sources you tick. Spend is never split by source.', attribution: 'Meta reporting. No GHL matching.' },
  spend: { unit: 'Account currency', about: 'Total Meta spend for the client in the period.', attribution: 'Meta reporting.' },
  attributed_bookings: { unit: 'Bookings', about: 'GHL bookings in the statuses you tick that exactly match one of the client’s own Meta campaigns.', attribution: 'Exact Meta ad, ad set and campaign match only. Unmatched bookings are counted separately and never credited.' },
  cost_per_booking: { unit: 'Account currency per booking', about: 'Meta spend divided by exactly attributed bookings in the statuses you tick.', attribution: 'Exact Meta match only. Unmatched bookings are excluded and counted separately.' },
  booking_value: { unit: 'USD', about: 'Expected value from structured GHL prices on every booking in the statuses you tick.', attribution: 'All selected GHL bookings, attributed or not. Payments and won deals are separate.' },
  booking_roas: { unit: 'Ratio (×)', about: 'Expected USD value of exactly attributed bookings divided by USD Meta spend.', attribution: 'Exact Meta match only. No ratio when spend is not in USD.' },
  collections: { unit: 'Chosen currency', about: 'Completed Square payments minus completed refunds in one currency. Can be negative.', attribution: 'Square only. Not booking value. No fee deduction.' },
};

export const STATUS_TEXT: Record<CalculationResult['status'], string> = {
  ready: 'Value shown',
  partial: 'Partial value. Some bookings have no structured price and are left out.',
  unavailable: 'No value. Data is missing or incomplete, so nothing is shown instead of zero.',
  zero_denominator: 'No value. The denominator is zero.',
  unpriced: 'No value. None of the bookings has a structured price.',
  no_bookings: 'No value. There are no bookings to value.',
  incompatible_currency: 'No value. Spend is not in USD.',
};

export const INPUT_LABEL: Record<string, string> = {
  dm: 'DM leads', website: 'Website leads', form: 'Instant form leads', spend: 'Meta spend', bookings: 'Bookings',
  unpriced: 'Bookings without a price', bookingValueUSD: 'Booking value (USD)', gross: 'Completed payments', refunded: 'Completed refunds',
};

/** Supported ISO codes the shared parser accepts. */
export const CURRENCIES: string[] = Intl.supportedValuesOf('currency').filter(calculationCurrency);

/* ------------------------------------------------------------------ Editable fields
 * Choices survive switching measure, so a mis-click never loses ticks. */
export interface RuleFields { metric: Metric | ''; sources: CalculationSource[]; statuses: BookingStatus[]; currency: string }
export const EMPTY_FIELDS: RuleFields = { metric: '', sources: [], statuses: [], currency: '' };

export function fieldsFrom(rule: CalculationRule | null | undefined, base: RuleFields = EMPTY_FIELDS): RuleFields {
  const r = parseCalculationRule(rule);
  if (!r) return { ...base, sources: [...base.sources], statuses: [...base.statuses] };
  return {
    metric: r.metric,
    sources: 'sources' in r ? [...r.sources] : [...base.sources],
    statuses: 'statuses' in r ? [...r.statuses] : [...base.statuses],
    currency: 'currency' in r ? r.currency : base.currency,
  };
}

export type Built = { ok: true; rule: CalculationRule } | { ok: false; reason: string };
/** The canonical rule for the chosen fields, or why it is not ready. */
export function buildRule(f: RuleFields): Built {
  if (!f.metric) return { ok: false, reason: 'Choose a measure.' };
  const kind = metricKind(f.metric);
  const raw = kind === 'sources' ? { metric: f.metric, sources: f.sources }
    : kind === 'statuses' ? { metric: f.metric, statuses: f.statuses }
      : kind === 'currency' ? { metric: f.metric, currency: f.currency } : { metric: f.metric };
  const rule = parseCalculationRule(raw);
  if (rule) return { ok: true, rule };
  return { ok: false, reason: kind === 'sources' ? 'Tick at least one lead source.' : kind === 'statuses' ? 'Tick at least one booking status.' : 'Choose a supported currency.' };
}

export const ruleKey = (rule: unknown) => { const r = parseCalculationRule(rule); return r ? JSON.stringify(r) : null; };
export const sameRule = (a: unknown, b: unknown) => { const k = ruleKey(a); return k !== null && k === ruleKey(b); };

export function describeRule(rule: unknown): string {
  const r = parseCalculationRule(rule);
  if (!r) return 'Unreadable definition';
  const label = CALCULATION_LABELS[r.metric];
  if ('sources' in r) return `${label} · ${r.sources.map(s => SOURCE_LABEL[s]).join(' + ')}`;
  if ('statuses' in r) return `${label} · ${r.statuses.map(s => STATUS_LABEL[s]).join(', ')}`;
  if ('currency' in r) return `${label} · ${r.currency}`;
  return label;
}

/** Fixed synthetic example for any valid rule. Never reads user data. */
export function localExample(rule: CalculationRule | null): CalculationResult | null {
  return rule ? calculationExample(rule) : null;
}

export function formatValue(r: Pick<CalculationResult, 'value' | 'unit'>): string {
  if (r.value === null) return 'No value';
  if (typeof r.value === 'string') return `${r.value} ${r.unit}`;
  if (r.unit === '×') return `${r.value.toFixed(2)}×`;
  if (r.unit === 'leads' || r.unit === 'bookings') return `${r.value} ${r.unit}`;
  return `${r.value.toFixed(2)} ${r.unit}`;
}

/* ------------------------------------------------------------------ Presets */

export interface Preset { id: string; label: string; name: string; rule: CalculationRule }
export const PRESETS: Preset[] = [
  { id: 'cpb', label: 'Confirmed + showed cost per booking', name: 'confirmed showed cpb', rule: { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] } },
  { id: 'cpl', label: 'Website + form cost per lead', name: 'website form cpl', rule: { metric: 'cost_per_lead', sources: ['website', 'form'] } },
];

/* ------------------------------------------------------------------ Chat request reader
 * Reads only explicit known labels from a copy of the unsent chat text. It
 * never guesses a client, never reads arithmetic and never leaves the browser.
 * A suggestion only fills fields. The person still chooses scope and submits. */
export type RequestSuggestion =
  | { status: 'suggested'; rule: CalculationRule; name: string | null; labels: string[]; clients: Client[]; othersUnchanged: boolean }
  | { status: 'review'; reason: string; clients: Client[] };

const REQUEST_MAX = 600;
const MEASURE_PHRASES: [RegExp, Metric][] = [
  [/\b(?:cost per (?:attributed )?booking|cpb)\b/g, 'cost_per_booking'],
  [/\b(?:cost per lead|cpl)\b/g, 'cost_per_lead'],
  [/\b(?:booking roas|roas)\b/g, 'booking_roas'],
  [/\b(?:expected booking value|booking value)\b/g, 'booking_value'],
  [/\b(?:square collections|collections)\b/g, 'collections'],
  [/\b(?:exact meta bookings|attributed bookings)\b/g, 'attributed_bookings'],
  [/\b(?:meta spend|ad spend|total spend)\b/g, 'spend'],
  [/\b(?:reported meta leads|reported leads|meta leads|lead count)\b/g, 'leads'],
];
const STATUS_WORD = '(?:confirmed|showed|new|cancell?ed|canceled|no[- ]?shows?|invalid)';
const SOURCE_WORD = '(?:dms?|website|(?:instant )?forms?)';
const SEP = '\\s*(?:,\\s*(?:and|or)?|\\+|/|&|\\band\\b|\\bor\\b)\\s*';
const STATUS_LIST = new RegExp(`\\b${STATUS_WORD}(?:${SEP}${STATUS_WORD})*\\b(\\s+(?:bookings?|appointments?))?`, 'g');
const SOURCE_LIST = new RegExp(`\\b${SOURCE_WORD}(?:${SEP}${SOURCE_WORD})*\\b(\\s+(?:leads?|cpl|cost per lead))?`, 'g');
const toStatus = (w: string): BookingStatus => w.startsWith('cancel') ? 'cancelled' : w.startsWith('no') && w !== 'new' ? 'noshow' : w as BookingStatus;
const toSource = (w: string): CalculationSource => w.startsWith('dm') ? 'dm' : w.includes('form') ? 'form' : 'website';
const ARITHMETIC = /[=÷×*^%<>{}[\]()]|\d\s*[-+/]\s*\d|\b(?:divided by|divide|multipl\w*|minus|plus|times|subtract\w*|sum of|formula|sql|select|where)\b/;
const NEGATION = /\b(?:not|dont|doesnt|never|except|excluding|exclude|without|minus|other than|skip|ignore|leave out|drop|remove|no longer)\b/;

function lists(text: string, re: RegExp, word: RegExp): { words: string[]; tail: boolean }[] {
  return [...text.matchAll(re)].map(m => ({ words: m[0].replace(m[1] ?? '', '').match(word) ?? [], tail: !!m[1] }));
}

export function readCalculationRequest(input: string, clients: Client[]): RequestSuggestion {
  const original = input.normalize('NFC').trim();
  const found = original.length <= REQUEST_MAX ? mentionedClients(original, clients) : [];
  const review = (reason: string): RequestSuggestion => ({ status: 'review', reason, clients: found });
  if (!original) return review('Choose a preset or fill in the measure below.');
  if (original.length > REQUEST_MAX) return review('This note is too long to read safely. Fill in the measure below.');
  // Client names are matched separately above. Remove them so a name never reads as a label.
  let text = original.toLowerCase().replace(/[’']/g, '').replace(/\s+/g, ' ');
  for (const c of found) {
    const name = c.name.toLowerCase().replace(/[’']/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (name) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, 'gu'), ' ; ');
  }
  if (ARITHMETIC.test(text)) return review('Formulas and arithmetic aren’t read. Choose one of the fixed measures below.');

  const metrics = new Set<Metric>();
  let rest = text;
  for (const [re, metric] of MEASURE_PHRASES) {
    if (re.test(rest)) metrics.add(metric);
    rest = rest.replace(re, ' ');
    re.lastIndex = 0;
  }
  if (!metrics.size) return review('No known measure was named, such as cost per booking or cost per lead. Choose one below.');
  if (metrics.size > 1) return review('More than one measure was named. Create each calculation separately.');
  const metric = [...metrics][0];
  const kind = metricKind(metric);
  const labels = [CALCULATION_LABELS[metric]];

  let rule: CalculationRule | null = null;
  if (kind === 'statuses' || kind === 'sources') {
    if (NEGATION.test(rest)) return review('Exclusions written as text aren’t read. Tick the ones to include below.');
    const word = kind === 'statuses' ? new RegExp(STATUS_WORD, 'g') : new RegExp(SOURCE_WORD, 'g');
    // A lone common word such as “new” or “form” counts only when followed by its noun.
    const groups = lists(rest, kind === 'statuses' ? STATUS_LIST : SOURCE_LIST, word).filter(g => g.words.length > 1 || g.tail);
    if (groups.length > 1) return review(`${kind === 'statuses' ? 'Booking statuses' : 'Lead sources'} appear in more than one place. Tick them below.`);
    if (!groups.length) return review(`No ${kind === 'statuses' ? 'booking statuses' : 'lead sources'} were named. Tick them below.`);
    rule = parseCalculationRule(kind === 'statuses'
      ? { metric, statuses: [...new Set(groups[0].words.map(toStatus))] }
      : { metric, sources: [...new Set(groups[0].words.map(toSource))] });
    if (rule && 'statuses' in rule) labels.push(...rule.statuses.map(s => STATUS_LABEL[s]));
    if (rule && 'sources' in rule) labels.push(...rule.sources.map(s => SOURCE_LABEL[s]));
  } else if (kind === 'currency') {
    const codes = [...new Set(original.match(/\b[A-Z]{3}\b/g) ?? [])].filter(calculationCurrency);
    if (codes.length !== 1) return review('Name exactly one currency code, such as USD. Choose it below.');
    rule = parseCalculationRule({ metric, currency: codes[0] });
    labels.push(codes[0]);
  } else rule = parseCalculationRule({ metric });
  if (!rule) return review('Those choices don’t form a supported calculation. Fill in the fields below.');

  // “our cost per booking” names a local label. Never invent one otherwise.
  const own = /\bour ((?:[a-z]+ ){0,3}?(?:cost per (?:attributed )?booking|cpb|cost per lead|cpl|booking roas|roas|booking value|collections|spend|leads))\b/.exec(text);
  const name = own ? calculationName(`our ${own[1]}`) : null;
  const othersUnchanged = /\b(?:other|all other|remaining) clients?\b[^.]*\b(?:unchanged|as (?:they are|is)|the same|alone|untouched)\b/.test(text)
    || /\bkeep\b[^.]*\bother clients?\b/.test(text);
  return { status: 'suggested', rule, name, labels, clients: found, othersUnchanged };
}

/* ------------------------------------------------------------------ Drafts and checks */

export const headOf = (h: CalculationHistory): { version: number; rule: CalculationRule | null } =>
  h.revisions[0] ? { version: h.revisions[0].version, rule: h.revisions[0].rule } : { version: 0, rule: null };
export const targetOf = (h: CalculationHistory): CalculationTarget => {
  const t = h.target;
  return { expectedUserId: t.expectedUserId, clientId: t.clientId, name: t.name, agencyVersion: t.agencyVersion, clientVersion: t.clientVersion };
};
export const selection = (userId: string, scope: CalculationScope, name: string): CalculationSelection => ({ expectedUserId: userId, clientId: scope, name });

/** The only body a member sends: who, where, the canonical name and the typed rule. Null until complete. */
export function proposalBody(userId: string, scope: CalculationScope | undefined, name: string, fields: RuleFields): CalculationSuggestion | null {
  const key = calculationName(name);
  const built = buildRule(fields);
  return scope === undefined || !key || !built.ok ? null : { expectedUserId: userId, clientId: scope, name: key, rule: built.rule };
}

export type CalculationChange = CalculationDraft['change'];
export const draftOf = (h: CalculationHistory, change: CalculationChange): CalculationDraft =>
  ({ target: targetOf(h), change: change.kind === 'publish' ? { kind: 'publish', rule: parseCalculationRule(change.rule) ?? change.rule } : { ...change } });

/** Stable identity: user, scope, canonical name, both server versions and the exact change. */
export function draftKey(d: CalculationDraft): string {
  const t = d.target;
  const c = d.change;
  const what = c.kind === 'publish' ? ['publish', ruleKey(c.rule)] : c.kind === 'restore' ? ['restore', c.version]
    : c.kind === 'accept' ? ['accept', c.proposalId] : ['remove'];
  return JSON.stringify([t.expectedUserId, t.clientId, t.name, t.agencyVersion, t.clientVersion, ...what]);
}

const sameEffective = (a: EffectiveCalculation | null | undefined, b: EffectiveCalculation | null | undefined) =>
  (!a && !b) || (!!a && !!b && a.source === b.source && a.version === b.version && sameRule(a.rule, b.rule));
const exampleShape = (e: CalculationExample | undefined) => !!e && typeof e === 'object' && typeof e.reference === 'boolean'
  && (e.result === null || (typeof e.result === 'object' && typeof e.result.formula === 'string'));

/** A confirmation is usable only for the exact signed draft, on synthetic data,
 * starting from the effective definition the Owner is looking at. */
export function previewMatches(p: CalculationPreview | null, d: CalculationDraft | null, h: CalculationHistory | null): boolean {
  if (!p || !d || !h || p.synthetic !== true || typeof p.confirmation !== 'string' || !p.confirmation) return false;
  if (!p.draft || draftKey(p.draft) !== draftKey(d) || !exampleShape(p.before) || !exampleShape(p.after)) return false;
  if (!sameEffective(p.before.effective, h.effective) || p.after.reference !== false) return false;
  if (d.change.kind === 'publish' && !sameRule(p.after.effective?.rule, d.change.rule)) return false;
  return true;
}

/** A history belongs to the editor only for the selected user, scope and canonical name. */
export const historyMatches = (h: CalculationHistory | null, userId: string, scope: CalculationScope | undefined, name: string | null) =>
  !!h && scope !== undefined && name !== null && h.target?.expectedUserId === userId && h.target.clientId === scope && h.target.name === name
  && Array.isArray(h.revisions);

/** Names in the list that are canonical. Anything else is ignored. */
export const listItems = (list: CalculationList) => (Array.isArray(list.items) ? list.items : []).filter(i => calculationName(i.name) === i.name);
export const ownItems = (list: CalculationList, scope: CalculationScope) => listItems(list).filter(i => i.source === (scope ? 'client' : 'agency'));
/** Pending proposals that answer this scope, newest first. Malformed ones are shown as unreadable. */
export const pendingOf = (list: CalculationList | null) => (list && Array.isArray(list.pending) ? list.pending : [])
  .filter(p => p && typeof p.id === 'string' && calculationName(p.name) === p.name)
  .slice(0, LIMITS.pending);

export function describeEffective(e: EffectiveCalculation | null, scope: CalculationScope): string {
  if (!e) return scope ? 'Nothing applies. Neither this client nor the agency has this calculation.' : 'Nothing applies. The agency has no version.';
  if (scope && e.source === 'agency') return `Inherits the agency version (v${e.version}). ${describeRule(e.rule)}.`;
  return `${e.source === 'client' ? 'Client version' : 'Agency version'} v${e.version}. ${describeRule(e.rule)}.`;
}

export function revisionNote(r: CalculationRevision, scope: CalculationScope): string {
  const what = r.rule === null ? (scope ? 'Reset. Inherits the agency version if there is one.' : 'Removed.') : describeRule(r.rule);
  return r.restoredVersion !== null ? `Restored v${r.restoredVersion}. ${what}` : what;
}

export function scopeEffect(scope: CalculationScope, client?: Pick<Client, 'name' | 'ordinal'>): string {
  return scope ? `Only ${client ? `#${client.ordinal} · ${client.name}` : 'this client'} changes. Other clients keep the agency version or nothing.`
    : 'Applies to every client without its own version. Clients with their own version are unchanged.';
}

export function changeSummary(d: CalculationDraft): string {
  const where = d.target.clientId ? 'for this client' : 'for the agency';
  const c = d.change;
  if (c.kind === 'publish') return `Publish “${d.target.name}” ${where}`;
  if (c.kind === 'accept') return `Accept the proposed “${d.target.name}” ${where}`;
  if (c.kind === 'remove') return d.target.clientId ? `Reset this client’s “${d.target.name}” so it inherits the agency` : `Remove “${d.target.name}” for the agency`;
  return `Restore v${c.version} of “${d.target.name}” as a new version`;
}

export { calculationName, parseCalculationRule, BOOKING_STATUSES, CALCULATION_SOURCES, CALCULATION_LABELS };
export type { CalculationProposal };
