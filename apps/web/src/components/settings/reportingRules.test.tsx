import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ReportingRule, ReportingRuleHistory, ReportingRulePreview, SessionInfo, User } from '@koup-agents/contracts';
import { applySuggestion, canManageReportingRules, chooseOrder, DEFAULT_REPORTING_RULE, draftKey, publishDraft, restoreDraft, suggestReportingRule } from './reportingRules';
import { canConfirm, currentDraft, initialRules, rulesReducer, type RulesAction, type RulesState } from './rulesState';
import { RuleControls, RuleHistory, RulePreview, RulesEditor, RuleStatus, TeachingSuggestion } from './ReportingRulesEditor';

const OWNER = '00000000-0000-4000-8000-000000000001';
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const user = (over: Partial<User> = {}): User => ({
  id: OWNER, handle: 'owner', displayName: 'Synthetic Owner', role: 'owner', approvalPower: 'all', canKillSwitch: true, canAdmin: true, active: true, ...over,
} as User);
const session = (u: User, viewingAs?: SessionInfo['viewingAs']) => ({ user: u, viewingAs });
const RULE: ReportingRule = { order: 'booking_value_first', includeCollections: true, separateDm: true };

function history(clientId: string | null, revisions: ReportingRuleHistory['revisions'], agencyVersion = 2): ReportingRuleHistory {
  const head = revisions[0];
  const agencyRule: ReportingRule = { order: 'collections_first', includeCollections: true, separateDm: false };
  return {
    target: { expectedUserId: OWNER, clientId, agencyVersion, clientVersion: clientId ? head?.version ?? 0 : 0 },
    effective: head?.rule ? { source: clientId ? 'client' : 'agency', version: head.version, rule: head.rule }
      : clientId && agencyVersion ? { source: 'agency', version: agencyVersion, rule: agencyRule } : { source: 'default', version: 0, rule: DEFAULT_REPORTING_RULE },
    revisions,
  };
}
const rev = (version: number, rule: ReportingRule | null, restoredVersion: number | null = null) => ({ version, rule, restoredVersion, createdAt: '2026-01-0' + (version + 1) + 'T00:00:00Z' });
const preview = (h: ReportingRuleHistory, change: ReportingRulePreview['draft']['change'], confirmation = 'opaque-1'): ReportingRulePreview => ({
  draft: { target: { ...h.target }, change }, synthetic: true, confirmation,
  before: { effective: h.effective, lines: ['Synthetic: bookings 10'] },
  after: { effective: { source: 'agency', version: 3, rule: RULE }, lines: ['Synthetic: booking value 1,000', 'Square collections 800', 'DM bookings 2'] },
});
const run = (s: RulesState, ...actions: RulesAction[]) => actions.reduce(rulesReducer, s);
const loadedAgency = (h = history(null, [rev(2, { ...DEFAULT_REPORTING_RULE }), rev(1, RULE)])) =>
  run(initialRules(OWNER), { type: 'scope', scope: null }, { type: 'start', kind: 'load', seq: 1 }, { type: 'loaded', seq: 1, history: h });

test('only the active Owner with the kill switch and no View as may manage reporting defaults', () => {
  strictEqual(canManageReportingRules(session(user())), true);
  strictEqual(canManageReportingRules(session(user(), { id: CLIENT, displayName: 'Member', previewId: CLIENT })), false);
  strictEqual(canManageReportingRules(session(user({ role: 'ops_manager', canKillSwitch: false }))), false); // admin
  strictEqual(canManageReportingRules(session(user({ role: 'media_buyer', canKillSwitch: false, canAdmin: false }))), false); // member
  strictEqual(canManageReportingRules(session(user({ canKillSwitch: false }))), false);
  strictEqual(canManageReportingRules(session(user({ role: 'ops_manager' }))), false);
  strictEqual(canManageReportingRules(session(user({ active: false }))), false);
});

test('the example note maps to exactly the three controls without choosing a scope', () => {
  const s = suggestReportingRule('Show booking value first, then Square collections separately. Break out DM bookings.');
  deepStrictEqual(s, { status: 'suggested', changes: RULE, labels: ['Booking value first', 'Square collections separately', 'Break out DM bookings'] });
  deepStrictEqual(applySuggestion(DEFAULT_REPORTING_RULE, s), RULE);
  deepStrictEqual(Object.keys(s.status === 'suggested' ? s.changes : {}).sort(), ['includeCollections', 'order', 'separateDm']);
  const partial = suggestReportingRule('Break out DM bookings');
  deepStrictEqual(applySuggestion({ order: 'collections_first', includeCollections: true, separateDm: false }, partial),
    { order: 'collections_first', includeCollections: true, separateDm: true });
});

test('choosing collections first enables collections until another order is chosen', () => {
  const first = chooseOrder(DEFAULT_REPORTING_RULE, 'collections_first');
  deepStrictEqual(first, applySuggestion(DEFAULT_REPORTING_RULE, suggestReportingRule('Show Square collections first')));
  strictEqual(first.includeCollections, true);
  const controls = (rule: ReportingRule) => renderToStaticMarkup(<RuleControls rule={rule} onChange={() => {}} />);
  match(controls(first), /<input type="checkbox"(?=[^>]*disabled="")(?=[^>]*checked="")/);
  match(controls(first), /Choose another order to turn this off/);
  doesNotMatch(controls(chooseOrder(first, 'as_asked')), /disabled=""/);
});

test('unsupported, negated, conflicting or financial text needs manual review', () => {
  for (const text of [
    '', '...', 'Show revenue by campaign', 'Do not break out DM bookings', 'Show booking value first, then Square collections first',
    'Show booking value first and subtract refunds from collections', 'Break out DM bookings for Mango', 'Should DM bookings be separate?',
    'Show booking value first. ' + 'x'.repeat(500),
  ]) strictEqual(suggestReportingRule(text).status, 'review', text);
});

test('drafts carry only the target versions and structured choices', () => {
  const h = history(CLIENT, [rev(1, RULE)]);
  const d = publishDraft(h, { ...RULE, extra: 'Show booking value first' } as ReportingRule);
  deepStrictEqual(d, { target: { expectedUserId: OWNER, clientId: CLIENT, agencyVersion: 2, clientVersion: 1 }, change: { kind: 'publish', rule: RULE } });
  doesNotMatch(JSON.stringify(d), /Show booking/);
  deepStrictEqual(restoreDraft(h, 0).change, { kind: 'restore', version: 0 });
  strictEqual(draftKey(d) === draftKey(publishDraft({ ...h, target: { ...h.target, agencyVersion: 3 } }, RULE)), false);
});

test('the editor stays in sync with approved state until the Owner edits', () => {
  let s = loadedAgency();
  deepStrictEqual(s.rule, DEFAULT_REPORTING_RULE);
  strictEqual(currentDraft(s), null);
  s = run(s, { type: 'edit', rule: { ...DEFAULT_REPORTING_RULE } });
  strictEqual(currentDraft(s), null, 'same values as the published head are not a change');
  s = run(s, { type: 'edit', rule: RULE });
  deepStrictEqual(currentDraft(s)?.change, { kind: 'publish', rule: RULE });
  const newer = history(null, [rev(3, RULE), rev(2, { ...DEFAULT_REPORTING_RULE })]);
  s = run(s, { type: 'start', kind: 'load', seq: 2 }, { type: 'loaded', seq: 2, history: newer });
  deepStrictEqual(s.rule, RULE, 'a reload keeps unsaved edits');
  const clean = run(loadedAgency(), { type: 'start', kind: 'load', seq: 2 }, { type: 'loaded', seq: 2, history: newer });
  deepStrictEqual(clean.rule, RULE, 'an untouched editor follows the newly approved version');
});

test('client scope shows inheritance or a full override and restores v0 to inherit', () => {
  const inheriting = history(CLIENT, [rev(2, null, 0), rev(1, RULE)]);
  const html = renderToStaticMarkup(<RuleStatus history={inheriting} />);
  match(html, /Agency default v2/);
  match(html, /inherits the agency setting \(v2\)/);
  const override = history(CLIENT, [rev(1, { ...RULE, separateDm: false })]);
  match(renderToStaticMarkup(<RuleStatus history={override} />), /Client override v1.*own override \(v1\)/);
  let s = run(initialRules(OWNER), { type: 'scope', scope: CLIENT }, { type: 'start', kind: 'load', seq: 1 }, { type: 'loaded', seq: 1, history: inheriting });
  deepStrictEqual(s.rule, inheriting.effective.rule, 'an inheriting client starts from what applies now');
  s = run(s, { type: 'edit', rule: { ...s.rule } });
  deepStrictEqual(currentDraft(s)?.change, { kind: 'publish', rule: inheriting.effective.rule }, 'pinning current values is an explicit override');
  s = run(initialRules(OWNER), { type: 'scope', scope: CLIENT }, { type: 'start', kind: 'load', seq: 1 }, { type: 'loaded', seq: 1, history: override }, { type: 'restore', version: 0 });
  deepStrictEqual(currentDraft(s), { target: override.target, change: { kind: 'restore', version: 0 } });
});

test('confirmation needs a matching server preview and an explicit review, and edits invalidate it', () => {
  let s = run(loadedAgency(), { type: 'edit', rule: RULE }, { type: 'start', kind: 'preview', seq: 2 });
  const draft = currentDraft(s)!;
  s = run(s, { type: 'previewed', seq: 2, preview: preview(s.history!, draft.change) });
  strictEqual(canConfirm(s), false, 'not reviewed yet');
  s = run(s, { type: 'reviewed', value: true });
  strictEqual(canConfirm(s), true);
  const edited = run(s, { type: 'edit', rule: { ...RULE, separateDm: false } });
  strictEqual(edited.preview, null);
  strictEqual(canConfirm(edited), false);
  strictEqual(canConfirm(run(s, { type: 'restore', version: 1 })), false);
  strictEqual(canConfirm(run(s, { type: 'scope', scope: CLIENT })), false);
  strictEqual(canConfirm(run(s, { type: 'discard' })), false);
  const other = { ...s, userId: '00000000-0000-4000-8000-000000000002' };
  strictEqual(canConfirm(other), false, 'another identity cannot use this confirmation');
});

test('slow and stale replies are ignored and writes never overlap', () => {
  let s = run(loadedAgency(), { type: 'edit', rule: RULE }, { type: 'start', kind: 'preview', seq: 2 });
  const first = preview(s.history!, currentDraft(s)!.change);
  s = run(s, { type: 'edit', rule: { ...RULE, includeCollections: false } });
  strictEqual(s.pending, null, 'an edit abandons the in-flight review');
  s = run(s, { type: 'previewed', seq: 2, preview: first });
  strictEqual(s.preview, null, 'a late review for older choices is dropped');
  s = run(s, { type: 'start', kind: 'preview', seq: 3 }, { type: 'previewed', seq: 3, preview: first });
  strictEqual(s.preview, null, 'a server review for a different draft is refused');
  match(s.error ?? '', /no longer matches/);
  s = run(s, { type: 'start', kind: 'preview', seq: 4 }, { type: 'previewed', seq: 4, preview: preview(s.history!, currentDraft(s)!.change) }, { type: 'reviewed', value: true },
    { type: 'start', kind: 'publish', seq: 5 });
  const again = run(s, { type: 'start', kind: 'publish', seq: 6 }, { type: 'edit', rule: DEFAULT_REPORTING_RULE }, { type: 'start', kind: 'load', seq: 7 });
  deepStrictEqual(again.pending, { kind: 'publish', seq: 5 }, 'a second write, edit or reload waits for the first');
  strictEqual(canConfirm(again), false);
  const stale = run(initialRules(OWNER), { type: 'scope', scope: null }, { type: 'start', kind: 'load', seq: 1 }, { type: 'scope', scope: CLIENT },
    { type: 'start', kind: 'load', seq: 2 }, { type: 'loaded', seq: 1, history: history(null, []) });
  strictEqual(stale.history, null, 'an agency reply cannot land in the client scope');
  strictEqual(run(stale, { type: 'loaded', seq: 2, history: { ...history(CLIENT, []), target: { ...history(CLIENT, []).target, expectedUserId: CLIENT } } }).history, null);
});

test('a 409 clears the confirmation and asks for a new review; publishing syncs history', () => {
  let s = run(loadedAgency(), { type: 'edit', rule: RULE }, { type: 'start', kind: 'preview', seq: 2 });
  s = run(s, { type: 'previewed', seq: 2, preview: preview(s.history!, currentDraft(s)!.change) }, { type: 'reviewed', value: true }, { type: 'start', kind: 'publish', seq: 3 });
  const conflicted = run(s, { type: 'conflict', seq: 3 });
  strictEqual(conflicted.preview, null);
  strictEqual(conflicted.reviewed, false);
  match(conflicted.notice?.text ?? '', /changed since you opened them/);
  deepStrictEqual(conflicted.rule, RULE, 'the Owner keeps the choices to review again');
  const published = history(null, [rev(3, RULE), rev(2, { ...DEFAULT_REPORTING_RULE }), rev(1, RULE)]);
  const done = run(s, { type: 'published', seq: 3, history: published });
  strictEqual(done.dirty, false);
  strictEqual(currentDraft(done), null);
  deepStrictEqual(done.rule, RULE);
  match(done.notice?.text ?? '', /Published v3/);
  strictEqual(run(s, { type: 'published', seq: 99, history: published }).history?.revisions.length, 2, 'a reply for another request changes nothing');
});

test('history offers restore as a new version and a separate v0 reset', () => {
  const h = history(null, [rev(3, RULE, 1), rev(2, { ...DEFAULT_REPORTING_RULE }), rev(1, RULE)]);
  const html = renderToStaticMarkup(<RuleHistory history={h} pendingRestore={null} onRestore={() => {}} />);
  match(html, /Reset to v0 · neutral/);
  match(html, /v3.*Restored v1\..*Current/);
  match(html, /v2.*As asked.*Restore<\/button>/);
  match(html, /v1.*Booking value first[^]*?disabled=""[^>]*>Restore/, 'restoring the same choices as the head is not offered');
  const client = renderToStaticMarkup(<RuleHistory history={history(CLIENT, [rev(1, null, 0)])} pendingRestore={null} onRestore={() => {}} />);
  match(client, /disabled=""[^>]*>.*Reset to v0 · inherit agency/, 'nothing to reset while already inheriting');
  match(client, /Original\. Inherits the agency default\.|Inherits the agency default/);
});

test('preview is labelled synthetic, shows both sides and gates confirmation', () => {
  const h = history(null, [rev(2, { ...DEFAULT_REPORTING_RULE })]);
  const p = preview(h, { kind: 'restore', version: 0 });
  const html = renderToStaticMarkup(<RulePreview preview={p} reviewed={false} busy={false} canPublish={false} onReviewed={() => {}} onConfirm={() => {}} onCancel={() => {}} />);
  match(html, /Synthetic example, not client data/);
  match(html, /Before · Agency default v2/);
  match(html, /After · Agency default v3/);
  match(html, /Reset to v0, the neutral default/);
  match(html, /I reviewed the before and after/);
  match(html, /disabled=""[^>]*>Confirm restore/);
});

test('controls, note and initial editor never choose a scope or call the server', () => {
  const controls = renderToStaticMarkup(<RuleControls rule={RULE} onChange={() => {}} />);
  match(controls, /aria-checked="true"[^>]*>Booking value first/);
  match(controls, /Show Square collections separately/);
  match(controls, /Break out DM bookings/);
  const note = renderToStaticMarkup(<TeachingSuggestion text="Show revenue by campaign" suggestion={suggestReportingRule('Show revenue by campaign')} ready onUse={() => {}} />);
  match(note, /Your note stays in this browser’s chat draft/);
  match(note, /Needs manual review/);
  doesNotMatch(note, /Use these choices/);
  const refuse = () => { throw Error('No request before an explicit scope'); };
  const html = renderToStaticMarkup(<RulesEditor userId={OWNER} clients={[{ id: CLIENT, ordinal: 4, name: 'Synthetic Spa', currency: null, serviceAreaCities: [] }]}
    teaching="Show booking value first, then Square collections separately. Break out DM bookings."
    client={{ reportingRules: refuse, previewReportingRule: refuse, publishReportingRule: refuse }} />);
  match(html, /<option value="" disabled="" selected="">Choose agency or one client/);
  match(html, /#4 · Synthetic Spa only/);
  match(html, /disabled=""[^>]*>Use these choices/);
  doesNotMatch(html, /Review change|Version history/);
});
