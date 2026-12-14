import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionInfo } from '@koup-agents/contracts';
import { applyPatch, diffCounts, lineDiff, withContext } from './diff';
import { DiffView } from './DiffView';
import { canEditRule, canEditScope, intelligenceAccess, settingsBadge } from './intelligenceAccess';
import { FailureNotice, parseTags, ScopeSelect, VersionMeta } from './intelligenceParts';

/* All values are synthetic. */
const MANGO = '00000000-0000-4000-8000-0000000000c1';
const PEAR = '00000000-0000-4000-8000-0000000000c2';
const user = (over: Partial<SessionInfo['user']>): Pick<SessionInfo, 'user' | 'viewingAs'> => ({
  viewingAs: undefined,
  user: { id: 'u', displayName: 'U', handle: 'u', active: true, role: 'media_buyer', canAdmin: false, canKillSwitch: false, approvalPower: 'none', ...over },
});
const OWNER = user({ role: 'owner', canAdmin: true, canKillSwitch: true });
const ADMIN = user({ role: 'ops_manager', canAdmin: true });
const MEMBER = user({});

test('the Owner manages everything, an Admin only their clients (and the learning proposals for them), a Member nothing, and View as is read-only', () => {
  deepStrictEqual(intelligenceAccess(OWNER), { owner: true, admin: false, viewOnly: false, prompts: true, learning: true, knowledge: true, rules: true });
  deepStrictEqual(intelligenceAccess(ADMIN), { owner: false, admin: true, viewOnly: false, prompts: false, learning: true, knowledge: true, rules: true });
  deepStrictEqual(intelligenceAccess(MEMBER), { owner: false, admin: false, viewOnly: false, prompts: false, learning: false, knowledge: false, rules: false });
  strictEqual(intelligenceAccess(user({ role: 'owner', canAdmin: true, canKillSwitch: true, active: false })).prompts, false, 'an inactive Owner gets nothing');
  strictEqual(intelligenceAccess(user({ role: 'ops_manager', canAdmin: true, active: false })).learning, false, 'an inactive Admin gets no inbox');
  strictEqual(intelligenceAccess(user({ role: 'system', canAdmin: true })).learning, false, 'the system user gets no inbox');

  strictEqual(canEditScope(OWNER, [], null), true);
  strictEqual(canEditScope(ADMIN, [MANGO], null), false, 'agency scope is Owner only');
  strictEqual(canEditScope(ADMIN, [MANGO], MANGO), true);
  strictEqual(canEditScope(ADMIN, [MANGO], PEAR), false);
  strictEqual(canEditScope(MEMBER, [MANGO], MANGO), false);
  const viewing = { ...OWNER, viewingAs: { id: 'm', displayName: 'M', previewId: 'p' } };
  strictEqual(canEditScope(viewing, [MANGO], MANGO), false);
  strictEqual(intelligenceAccess(viewing).viewOnly, true);

  strictEqual(canEditRule(ADMIN, [MANGO], MANGO, 'answer'), true);
  strictEqual(canEditRule(ADMIN, [MANGO], MANGO, 'workflow'), true);
  strictEqual(canEditRule(ADMIN, [MANGO], MANGO, 'calculation'), false, 'calculations are Owner only');
  strictEqual(canEditRule(OWNER, [], MANGO, 'calculation'), true);
  strictEqual(canEditRule(viewing, [], null, 'calculation'), false);
});

test('line diffs keep unchanged lines, mark edits and collapse long unchanged runs', () => {
  const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n');
  const after = ['a', 'b', 'c', 'D', 'e', 'f', 'g', 'h', 'i'].join('\n');
  const lines = lineDiff(before, after);
  deepStrictEqual(diffCounts(lines), { added: 2, removed: 1 });
  deepStrictEqual(lines.filter(l => l.kind !== 'same').map(l => `${l.kind}:${l.text}`), ['del:d', 'add:D', 'add:i']);
  deepStrictEqual(lineDiff('', 'x'), [{ kind: 'add', text: 'x' }]);
  deepStrictEqual(lineDiff('x', ''), [{ kind: 'del', text: 'x' }]);
  deepStrictEqual(diffCounts(lineDiff('same', 'same')), { added: 0, removed: 0 });
  const rows = withContext(lineDiff(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), Array.from({ length: 20 }, (_, i) => i === 10 ? 'changed' : `l${i}`).join('\n')), 1);
  deepStrictEqual(rows.map(r => r.kind), ['gap', 'same', 'del', 'add', 'same', 'gap']);
});

test('a prompt patch applies once, appends, and refuses when its text is gone', () => {
  deepStrictEqual(applyPatch('Be brief.\nUse tables.', { find: 'Use tables.', replace: 'Use tables for numbers.' }), { ok: true, text: 'Be brief.\nUse tables for numbers.' });
  const appended = applyPatch('Be brief.', { append: 'Say the period.' });
  strictEqual(appended.ok && appended.text.endsWith('Say the period.'), true);
  strictEqual(appended.ok && appended.text.startsWith('Be brief.'), true);
  strictEqual(applyPatch('Be brief.', { find: 'Use tables.', replace: 'x' }).ok, false);
});

test('diff, stale, lint and scope controls render their state', () => {
  const diff = renderToStaticMarkup(<DiffView before={'one\ntwo'} after={'one\nthree'} beforeLabel="v2" afterLabel="Your change" />);
  match(diff, /v2/); match(diff, /Your change/); match(diff, /two/); match(diff, /three/);
  const same = renderToStaticMarkup(<DiffView before="x" after="x" />);
  match(same, /No change/i);

  const stale = renderToStaticMarkup(<FailureNotice what="This prompt" onReload={() => {}} failure={{ ok: false, kind: 'stale', message: 'm', conflict: { message: 'm', currentVersion: 7, diff: '- a\n+ b' } }} />);
  match(stale, /This prompt changed since you opened it/); match(stale, /Version 7 is now current/); match(stale, /Load latest/); match(stale, /\+ b/);
  const lint = renderToStaticMarkup(<FailureNotice failure={{ ok: false, kind: 'lint', message: 'x', issues: [{ rule: 'tool_grant', message: 'Prompts cannot grant tools.', excerpt: 'use update_budget' }] }} />);
  match(lint, /Not saved\. Fix these first\./); match(lint, /Prompts cannot grant tools\./); match(lint, /use update_budget/); doesNotMatch(lint, /tool_grant/);
  const refused = renderToStaticMarkup(<FailureNotice failure={{ ok: false, kind: 'forbidden', message: 'Only the Owner can change prompts.' }} />);
  match(refused, /Only the Owner can change prompts\./); doesNotMatch(refused, /Load latest/);

  const scope = renderToStaticMarkup(<ScopeSelect clients={[{ id: MANGO, ordinal: 1, name: 'Mango', currency: 'USD', serviceAreaCities: [] }]} value={MANGO} onChange={() => {}} agencyNote="default" />);
  match(scope, /Agency/); match(scope, /Mango/);
  deepStrictEqual(parseTags(' Leads, DM ,leads,, show rate '), ['leads', 'dm', 'show rate']);
  strictEqual(parseTags(Array.from({ length: 20 }, (_, i) => `t${i}`).join(',')).length, 12);
});

test('a restored version says so once', () => {
  const legacy = renderToStaticMarkup(<VersionMeta version={4} createdAt="2026-12-01T10:00:00Z" restoredVersion={1} note="Restored version 1." />);
  match(legacy, /Restored v1/); doesNotMatch(legacy, /Restored version 1\./);
  const current = renderToStaticMarkup(<VersionMeta version={4} createdAt="2026-12-01T10:00:00Z" restoredVersion={1} note={null} />);
  strictEqual(current.match(/Restored/g)?.length, 1);
  const own = renderToStaticMarkup(<VersionMeta version={4} createdAt="2026-12-01T10:00:00Z" restoredVersion={1} note="Back to the short version" />);
  match(own, /Restored v1/); match(own, /Back to the short version/);
});

test('a stale notice offers Load latest whenever it says so, and never promises a control it lacks', () => {
  const failure = { ok: false as const, kind: 'stale' as const, message: 'm', conflict: { message: 'm', currentVersion: 3 } };
  const withControl = renderToStaticMarkup(<FailureNotice what="This rule" failure={failure} onReload={() => {}} />);
  match(withControl, /Load the latest version/); match(withControl, />Load latest</);
  const without = renderToStaticMarkup(<FailureNotice what="This rule" failure={failure} />);
  doesNotMatch(without, /Load latest|Load the latest/); match(without, /Reload this page/);
});

test('the sidebar Settings entry shows the Learning count only to people who can open the inbox', () => {
  strictEqual(settingsBadge(OWNER, 3), 3);
  strictEqual(settingsBadge(ADMIN, 2), 2);
  strictEqual(settingsBadge(MEMBER, 4), 0);
  strictEqual(settingsBadge(OWNER, 0), 0);
  strictEqual(settingsBadge({ ...OWNER, viewingAs: { id: 'm', displayName: 'M', previewId: 'p' } }, 3), 0);
});
