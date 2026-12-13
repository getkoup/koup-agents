import { deepStrictEqual, doesNotMatch, match, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SessionInfo, User, WorkflowHistory, WorkflowList, WorkflowPreview, WorkflowRevision } from '@koup-agents/contracts';
import { api } from '@/lib/api';
import {
  canManageWorkflows, composeInstructions, draftKey, parseWorkflowNote, publishDraft, removeDraft, stepsFrom, testExamples, STEP_LIMIT,
} from './chatWorkflows';
import { canConfirm, currentDraft, draftProblem, initialWorkflow, selected, workflowReducer, type WorkflowAction, type WorkflowState } from './workflowState';
import {
  ExamplesView, NoteCard, PhraseField, WorkflowAbout, WorkflowEditor, WorkflowHistoryView, WorkflowListView, WorkflowPreviewView, WorkflowStatus,
} from './ChatWorkflowsEditor';

const OWNER = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const CLIENT = '00000000-0000-4000-8000-0000000000c1';
const NOTE = 'When I say ‘do daily analysis’, compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.';
const PHRASE = 'do daily analysis';
const STEPS = ['Compare yesterday’s bookings with the previous day', 'Check cancellations', 'Suggest one action'];
const INSTRUCTIONS = '1. Compare yesterday’s bookings with the previous day\n2. Check cancellations\n3. Suggest one action';

const user = (over: Partial<User> = {}): User => ({
  id: OWNER, handle: 'owner', displayName: 'Synthetic Owner', role: 'owner', approvalPower: 'all', canKillSwitch: true, canAdmin: true, active: true, ...over,
} as User);
const session = (u: User, viewingAs?: SessionInfo['viewingAs']) => ({ user: u, viewingAs });
const rev = (version: number, instructions: string | null, restoredVersion: number | null = null): WorkflowRevision =>
  ({ version, instructions, restoredVersion, createdAt: `2026-01-0${version + 1}T00:00:00Z` });
function history(clientId: string | null, revisions: WorkflowRevision[], phrase = PHRASE, agencyVersion = 0, userId = OWNER): WorkflowHistory {
  const head = revisions[0];
  const own = head?.instructions != null ? { source: clientId ? 'client' as const : 'agency' as const, version: head.version, instructions: head.instructions } : null;
  return {
    target: { expectedUserId: userId, clientId, phrase, agencyVersion: clientId ? agencyVersion : head?.version ?? 0, clientVersion: clientId ? head?.version ?? 0 : 0 },
    effective: own ?? (clientId && agencyVersion ? { source: 'agency', version: agencyVersion, instructions: '1. Agency step' } : null),
    revisions,
  };
}
const preview = (s: WorkflowState, confirmation = 'opaque-1'): WorkflowPreview => ({
  draft: JSON.parse(JSON.stringify(currentDraft(s))), confirmation,
  before: s.history!.effective, after: { source: s.scope ? 'client' : 'agency', version: 9, instructions: INSTRUCTIONS },
});
const run = (s: WorkflowState, ...actions: WorkflowAction[]) => actions.reduce(workflowReducer, s);
const opened = (h = history(null, []), scope: string | null = null, phrase = PHRASE) =>
  run(initialWorkflow(OWNER), { type: 'scope', scope }, { type: 'select', phrase }, { type: 'start', kind: 'history', seq: 1, phrase }, { type: 'loaded', seq: 1, history: h });
const fromNote = () => run(initialWorkflow(OWNER), { type: 'scope', scope: null }, { type: 'fill', phrase: PHRASE, steps: STEPS },
  { type: 'start', kind: 'history', seq: 1, phrase: PHRASE }, { type: 'loaded', seq: 1, history: history(null, []) });
const previewed = (s: WorkflowState, seq = 10) => {
  const p = run(s, { type: 'start', kind: 'preview', seq });
  return run(p, { type: 'previewed', seq, preview: preview(p) }, { type: 'reviewed', value: true });
};

/* ------------------------------------------------------------------ Parser */

test('the Owner’s exact note becomes a reusable phrase and three editable steps', () => {
  deepStrictEqual(parseWorkflowNote(NOTE), { status: 'suggested', phrase: PHRASE, key: PHRASE, steps: STEPS });
  deepStrictEqual(composeInstructions(STEPS), { ok: true, instructions: INSTRUCTIONS });
  deepStrictEqual(stepsFrom(INSTRUCTIONS), STEPS, 'stored steps round-trip into the editor');
});

test('straight and curly single or double quotes and any casing give the same canonical phrase', () => {
  for (const note of [
    "When I say 'do daily analysis', compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.",
    'When I say "do daily analysis", compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.',
    'When I say “do daily analysis”, compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.',
    'WHEN I SAY ‘Do Daily Analysis’ compare yesterday’s bookings with the previous day, check cancellations, and suggest one action',
    'when i say: "do daily analysis." compare yesterday’s bookings with the previous day; check cancellations; then suggest one action',
    'When  I  say  ‘do   daily analysis,’  compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.',
  ]) {
    const s = parseWorkflowNote(note);
    strictEqual(s.status, 'suggested', note);
    if (s.status === 'suggested') {
      strictEqual(s.key, PHRASE, note);
      deepStrictEqual(s.steps, STEPS, note);
    }
  }
  const apostrophe = parseWorkflowNote('When I say ‘check today’s bookings’, list new bookings and flag cancellations.');
  deepStrictEqual(apostrophe, { status: 'suggested', phrase: 'check today’s bookings', key: 'check today’s bookings', steps: ['List new bookings and flag cancellations'] });
  deepStrictEqual(parseWorkflowNote('When I say “watch spend”, flag spend over $1,000, and show changes.'),
    { status: 'suggested', phrase: 'watch spend', key: 'watch spend', steps: ['Flag spend over $1,000', 'Show changes'] });
});

test('nothing is hardcoded to one business: any phrase and steps work the same way', () => {
  const s = parseWorkflowNote('When I say "Weekly Wrap-Up!", summarize leads by source. Then list three open questions');
  deepStrictEqual(s, { status: 'suggested', phrase: 'Weekly Wrap-Up!', key: 'weekly wrap-up', steps: ['Summarize leads by source', 'List three open questions'] });
});

test('ambiguous or unsafe notes need deliberate manual editing and never suggest a workflow', () => {
  for (const note of [
    '', '   ', 'do daily analysis', 'Compare bookings every day', 'If I say ‘x’, do y',
    'When I say do daily analysis, compare bookings',               // no quotes
    'When I say ‘do daily analysis, compare bookings',              // unclosed
    'When I say ‘do daily analysis” compare bookings',             // mismatched
    "When I say 'a', compare 'b', then check c",                    // quotes could close in two places
    'When I say ‘report’, do x. When I say ‘other’, do y',          // two phrases
    'When I say ‘/teach me’, do x',                                 // a command is not a phrase
    'When I say ‘…’, do x',                                         // no letters or numbers
    `When I say ‘${'x'.repeat(121)}’, do x`,                        // over the phrase limit, never truncated
    'When I say ‘do daily analysis’,',                              // no steps
    `When I say ‘go’, ${Array.from({ length: STEP_LIMIT + 1 }, (_, i) => `step ${i}`).join(', ')}`,
    `When I say ‘go’, ${'long '.repeat(80)}`,
    'When I say ‘go’, ' + 'x'.repeat(1700),
  ]) strictEqual(parseWorkflowNote(note).status, 'review', JSON.stringify(note));
});

test('steps are bounded, numbered and never truncated', () => {
  deepStrictEqual(composeInstructions(['', '  ']), { ok: false, reason: 'Add at least one step.' });
  strictEqual(composeInstructions(Array(STEP_LIMIT + 1).fill('x')).ok, false);
  strictEqual(composeInstructions(['x'.repeat(301)]).ok, false);
  strictEqual(composeInstructions(['x'.repeat(300), 'y'.repeat(300), 'z'.repeat(300), 'w'.repeat(300)]).ok, false, 'over 1200 together');
  strictEqual(composeInstructions(['bad​step']).ok, false);
  strictEqual(composeInstructions(['bad\uE000step']).ok, false);
  deepStrictEqual(composeInstructions(['Review cafe\u0301 bookings']), { ok: true, instructions: '1. Review café bookings' });
  deepStrictEqual(composeInstructions([' a \n b ', '', 'c']), { ok: true, instructions: '1. a b\n2. c' });
});

/* ------------------------------------------------------------------ Role and scope */

test('only the active Owner with the kill switch and no View as may manage workflows', () => {
  strictEqual(canManageWorkflows(session(user())), true);
  strictEqual(canManageWorkflows(session(user(), { id: CLIENT, displayName: 'Member', previewId: CLIENT })), false);
  strictEqual(canManageWorkflows(session(user({ role: 'ops_manager', canKillSwitch: false }))), false);
  strictEqual(canManageWorkflows(session(user({ role: 'media_buyer', canKillSwitch: false, canAdmin: false }))), false);
  strictEqual(canManageWorkflows(session(user({ canKillSwitch: false }))), false);
  strictEqual(canManageWorkflows(session(user({ active: false }))), false);
});

test('the editor needs a deliberate scope and makes no request before one is chosen', () => {
  const refuse = () => { throw Error('No request before an explicit scope'); };
  const html = renderToStaticMarkup(<WorkflowEditor userId={OWNER} note={NOTE}
    clients={[{ id: CLIENT, ordinal: 4, name: 'Synthetic Spa', currency: null, serviceAreaCities: [] }]}
    client={{ chatWorkflows: refuse, chatWorkflowHistory: refuse, previewChatWorkflow: refuse, publishChatWorkflow: refuse }} />);
  match(html, /<option value="" disabled="" selected="">Choose agency or one client/);
  match(html, /Agency · every client without its own version/);
  match(html, /#4 · Synthetic Spa only/);
  match(html, /Your note stays in this browser’s chat draft/);
  match(html, /disabled=""[^>]*>Use this phrase and steps/);
  match(html, /Mira and the Account Analyst/);
  doesNotMatch(html, /Review change|Version history|Phrase<\/label>/);
});

test('who uses it and the limits are stated in plain words', () => {
  const html = renderToStaticMarkup(<WorkflowAbout />);
  match(html, /Who uses it.*Mira and the Account Analyst/);
  match(html, /Phrase up to 120 characters\. Up to 8 steps of 300 characters each, 1200 total/);
  match(html, /Up to 20 workflows in each scope\. History shows the latest 20 versions/);
  match(html, /A client workflow replaces the agency one only when that client is selected/);
});

test('a client inherits the agency workflow until it publishes its own, and removing restores inheritance', () => {
  const inheriting = history(CLIENT, [], PHRASE, 3);
  match(renderToStaticMarkup(<WorkflowStatus history={inheriting} />), /Agency workflow v3.*inherits the agency workflow \(v3\)/);
  let s = opened(inheriting, CLIENT);
  deepStrictEqual(s.steps, ['Agency step'], 'an inheriting client starts from what applies now');
  strictEqual(currentDraft(s), null);
  s = run(s, { type: 'steps', steps: ['Agency step'] });
  deepStrictEqual(currentDraft(s)?.change, { kind: 'publish', instructions: '1. Agency step' }, 'pinning the same steps is an explicit client version');
  const own = history(CLIENT, [rev(1, INSTRUCTIONS)], PHRASE, 3);
  match(renderToStaticMarkup(<WorkflowStatus history={own} />), /Client workflow v1.*own version \(v1\)/);
  s = run(opened(own, CLIENT), { type: 'remove' });
  deepStrictEqual(currentDraft(s), removeDraft(own));
  strictEqual(currentDraft(run(opened(inheriting, CLIENT), { type: 'remove' })), null, 'nothing of its own to remove');
});

test('the list shows active and recently removed phrases with the per-scope count', () => {
  const list: WorkflowList = { items: [{ phrase: PHRASE, source: 'client' }, { phrase: 'weekly wrap-up', source: 'agency' }, { phrase: 'old phrase', source: null }] };
  const html = renderToStaticMarkup(<WorkflowListView list={list} scope={CLIENT} loading={false} current={PHRASE} onOpen={() => {}} onRetry={() => {}} />);
  match(html, /1 of 20 in this scope/);
  match(html, /“do daily analysis”.*This client.*disabled=""[^>]*>Open/);
  match(html, /“weekly wrap-up”.*Inherited from agency/);
  match(html, /Recently removed.*“old phrase”/);
  const full: WorkflowList = { items: Array.from({ length: 20 }, (_, i) => ({ phrase: `p${i}`, source: 'agency' as const })) };
  let s = run(opened(), { type: 'list', seq: 50 }, { type: 'listed', seq: 50, scope: null, list: full }, { type: 'steps', steps: STEPS });
  match(draftProblem(s) ?? '', /already has 20 workflows/);
  strictEqual(currentDraft(s), null);
  s = run(s, { type: 'list', seq: 51 }, { type: 'listed', seq: 51, scope: CLIENT, list: { items: [] } });
  strictEqual(s.list, full, 'a list for another scope is ignored');
});

/* ------------------------------------------------------------------ Selection and examples */

test('an edited phrase selects a different workflow and drops the old history and review', () => {
  const loaded = opened(history(null, [rev(1, '1. Old step')]));
  deepStrictEqual(run(loaded, { type: 'phrase', phrase: 'new question' }).steps, [''], 'loaded instructions belong to one phrase');
  let s = previewed(run(opened(history(null, [rev(1, '1. Old step')])), { type: 'steps', steps: STEPS }));
  strictEqual(canConfirm(s), true);
  s = run(s, { type: 'phrase', phrase: 'DO DAILY ANALYSIS?' });
  strictEqual(selected(s), true, 'casing and final punctuation name the same workflow');
  strictEqual(canConfirm(s), true);
  s = run(s, { type: 'phrase', phrase: 'do daily analysis now' });
  strictEqual(selected(s), false);
  strictEqual(s.history, null);
  strictEqual(s.preview, null);
  strictEqual(currentDraft(s), null, 'nothing can be reviewed until the new phrase is opened');
  deepStrictEqual(s.steps, STEPS, 'typed steps stay for the new phrase');
  const late = run(s, { type: 'start', kind: 'history', seq: 20, phrase: 'do daily analysis now' }, { type: 'loaded', seq: 20, history: history(null, []) });
  strictEqual(late.history, null, 'a history for the old phrase cannot land on the new one');
  const fresh = run(s, { type: 'start', kind: 'history', seq: 21, phrase: 'do daily analysis now' }, { type: 'loaded', seq: 21, history: history(null, [], 'do daily analysis now') });
  strictEqual(currentDraft(fresh)?.target.phrase, 'do daily analysis now');
  strictEqual(run(s, { type: 'start', kind: 'history', seq: 22, phrase: PHRASE }).pending, null, 'only the phrase typed now can be opened');
});

test('examples are checked locally with the shared matcher and show the resulting guidance', () => {
  const results = testExamples(PHRASE, INSTRUCTIONS, ['Do daily analysis', '  do   DAILY analysis? ', 'do daily analysis please', 'do daily-analysis', 'how were bookings yesterday?', '', 'please do daily analysis']);
  deepStrictEqual(results.map(r => [r.example, r.matches]), [
    ['Do daily analysis', true], ['do DAILY analysis?', true], ['do daily analysis please', false], ['do daily-analysis', false],
    ['how were bookings yesterday?', false], ['please do daily analysis', false],
  ]);
  ok(results.every(r => r.guidance === (r.matches ? INSTRUCTIONS : null)));
  const html = renderToStaticMarkup(<ExamplesView phrase={PHRASE} guidance={INSTRUCTIONS} value={'Do daily analysis!\nhow were bookings yesterday?'} onChange={() => {}} />);
  match(html, /Nothing is sent, saved or answered/);
  match(html, /“Do daily analysis!”.*Uses this workflow.*Compare yesterday’s bookings with the previous day.*Suggest one action/);
  match(html, /“how were bookings yesterday\?”.*No match.*This phrase doesn’t apply/);
  const removed = renderToStaticMarkup(<ExamplesView phrase={PHRASE} guidance={null} value="do daily analysis" onChange={() => {}} />);
  match(removed, /no workflow would apply/);
  doesNotMatch(removed, /Uses this workflow/);
});

test('the phrase field explains the canonical match and refuses commands', () => {
  match(renderToStaticMarkup(<PhraseField value="Do Daily Analysis." canonical={PHRASE} loaded={false} busy={false} onChange={() => {}} onOpen={() => {}} />),
    /Matches “do daily analysis”\. Open it/);
  const bad = renderToStaticMarkup(<PhraseField value="/teach" canonical={null} loaded={false} busy={false} onChange={() => {}} onOpen={() => {}} />);
  match(bad, /aria-invalid="true"/);
  match(bad, /cannot start with \//);
  match(bad, /disabled=""[^>]*>Open/);
});

/* ------------------------------------------------------------------ Approval and stale state */

test('approval needs a matching server preview and an explicit check, and edits, scope or user invalidate it', () => {
  let s = fromNote();
  deepStrictEqual(currentDraft(s), publishDraft(s.history!, INSTRUCTIONS));
  s = run(s, { type: 'start', kind: 'preview', seq: 2 });
  s = run(s, { type: 'previewed', seq: 2, preview: preview(s) });
  strictEqual(canConfirm(s), false, 'not checked yet');
  s = run(s, { type: 'reviewed', value: true });
  strictEqual(canConfirm(s), true);
  strictEqual(canConfirm(run(s, { type: 'steps', steps: [...STEPS, 'Another step'] })), false);
  strictEqual(canConfirm(run(s, { type: 'scope', scope: CLIENT })), false);
  strictEqual(canConfirm(run(s, { type: 'discard' })), false);
  strictEqual(canConfirm(run(s, { type: 'remove' })), false);
  strictEqual(canConfirm({ ...s, userId: OTHER }), false, 'another identity cannot use this confirmation');
  const blank = { ...preview(s), confirmation: '' };
  strictEqual(run(s, { type: 'start', kind: 'preview', seq: 3 }, { type: 'previewed', seq: 3, preview: blank }).preview, null);
  const changed = run(s, { type: 'scope', scope: CLIENT });
  deepStrictEqual(changed.steps, ['']);
  strictEqual(changed.history, null);
});

test('a client’s loaded workflow or edits cannot prefill another scope', () => {
  const client = opened(history(CLIENT, [rev(1, '1. Client-only instructions')]), CLIENT);
  for (const previous of [client, run(client, { type: 'steps', steps: ['Edited client-only instructions'] })]) {
    const agency = run(previous, { type: 'scope', scope: null });
    strictEqual(agency.phrase, '');
    strictEqual(agency.dirty, false);
    const reopened = run(agency, { type: 'phrase', phrase: PHRASE }, { type: 'start', kind: 'history', seq: 4, phrase: PHRASE },
      { type: 'loaded', seq: 4, history: history(null, [rev(1, '1. Agency instructions')]) });
    deepStrictEqual(reopened.steps, ['Agency instructions']);
    strictEqual(currentDraft(reopened), null);
  }
});

test('slow and stale replies are ignored and writes never overlap', () => {
  let s = run(fromNote(), { type: 'start', kind: 'preview', seq: 2 });
  const first = preview(s);
  s = run(s, { type: 'steps', steps: ['Only one step'] });
  strictEqual(s.pending, null, 'an edit abandons the in-flight review');
  s = run(s, { type: 'previewed', seq: 2, preview: first });
  strictEqual(s.preview, null, 'a late review for older steps is dropped');
  s = run(s, { type: 'start', kind: 'preview', seq: 3 }, { type: 'previewed', seq: 3, preview: first });
  strictEqual(s.preview, null, 'a server review for a different draft is refused');
  match(s.error ?? '', /no longer matches/);
  s = previewed(s, 4);
  s = run(s, { type: 'start', kind: 'publish', seq: 5 });
  const again = run(s, { type: 'start', kind: 'publish', seq: 6 }, { type: 'steps', steps: STEPS }, { type: 'phrase', phrase: 'other' },
    { type: 'scope', scope: CLIENT }, { type: 'remove' }, { type: 'discard' });
  deepStrictEqual(again.pending, { kind: 'publish', seq: 5 }, 'a second write, edit, phrase or scope change waits for the first');
  strictEqual(again.phrase, PHRASE);
  strictEqual(canConfirm(again), false);
  const scoped = run(initialWorkflow(OWNER), { type: 'scope', scope: null }, { type: 'select', phrase: PHRASE }, { type: 'start', kind: 'history', seq: 1, phrase: PHRASE },
    { type: 'scope', scope: CLIENT });
  strictEqual(run(scoped, { type: 'loaded', seq: 1, history: history(null, []) }).history, null, 'an agency reply cannot land in the client scope');
  const mine = run(initialWorkflow(OWNER), { type: 'scope', scope: null }, { type: 'select', phrase: PHRASE }, { type: 'start', kind: 'history', seq: 1, phrase: PHRASE });
  strictEqual(run(mine, { type: 'loaded', seq: 1, history: history(null, [], PHRASE, 0, OTHER) }).history, null, 'another user’s reply is ignored');
});

test('a 409 clears the approval and keeps the steps; publishing syncs to the new head', () => {
  const s = run(previewed(fromNote()), { type: 'start', kind: 'publish', seq: 30 });
  const conflicted = run(s, { type: 'conflict', seq: 30 });
  strictEqual(conflicted.preview, null);
  strictEqual(conflicted.reviewed, false);
  match(conflicted.notice?.text ?? '', /changed since you opened it/);
  deepStrictEqual(conflicted.steps, STEPS);
  const reloaded = run(conflicted, { type: 'start', kind: 'history', seq: 31, phrase: PHRASE }, { type: 'loaded', seq: 31, history: history(null, [rev(1, '1. Someone else')]) });
  deepStrictEqual(currentDraft(reloaded)?.target.agencyVersion, 1, 'the next review uses the newer version');
  deepStrictEqual(reloaded.steps, STEPS);
  const done = run(s, { type: 'published', seq: 30, history: history(null, [rev(1, INSTRUCTIONS)]) });
  strictEqual(done.dirty, false);
  strictEqual(currentDraft(done), null);
  match(done.notice?.text ?? '', /Published v1 of “do daily analysis”/);
  strictEqual(run(s, { type: 'published', seq: 99, history: history(null, [rev(1, INSTRUCTIONS)]) }).history?.revisions.length, 0, 'a reply for another request changes nothing');
});

test('restore and remove go through the same review and history offers only real changes', () => {
  const h = history(null, [rev(3, null), rev(2, INSTRUCTIONS, 1), rev(1, INSTRUCTIONS)]);
  let s = run(opened(h), { type: 'restore', version: 2 });
  deepStrictEqual(currentDraft(s)?.change, { kind: 'restore', version: 2 });
  s = previewed(s);
  strictEqual(canConfirm(s), true);
  strictEqual(canConfirm(run(s, { type: 'restore', version: 1 })), false, 'choosing another version needs a new review');
  const html = renderToStaticMarkup(<WorkflowHistoryView history={h} pending={null} onRestore={() => {}} />);
  match(html, /Version history for “do daily analysis”/);
  match(html, /v3.*Removed\..*Current/);
  match(html, /v2.*Restored v1\. 3 steps.*Restore v2/);
  const active = history(null, [rev(2, INSTRUCTIONS), rev(1, INSTRUCTIONS)]);
  match(renderToStaticMarkup(<WorkflowHistoryView history={active} pending={null} onRestore={() => {}} />), /disabled=""[^>]*>Restore/, 'same steps as the head');
  const p: WorkflowPreview = { draft: removeDraft(active), confirmation: 'c', before: { source: 'agency', version: 2, instructions: INSTRUCTIONS }, after: null };
  const view = renderToStaticMarkup(<WorkflowPreviewView preview={p} reviewed={false} busy={false} canPublish={false} onReviewed={() => {}} onConfirm={() => {}} onCancel={() => {}} />);
  match(view, /Remove “do daily analysis” for the agency/);
  match(view, /Before · Agency workflow v2.*Check cancellations/);
  match(view, /After · No workflow.*answered normally/);
  match(view, /I reviewed the before and after/);
  match(view, /disabled=""[^>]*>Confirm removal/);
});

/* ------------------------------------------------------------------ Safety */

test('drafts and requests carry only the target and approved steps, never the note or examples', async () => {
  const s = previewed(fromNote());
  const d = currentDraft(s)!;
  deepStrictEqual(d, { target: { expectedUserId: OWNER, clientId: null, phrase: PHRASE, agencyVersion: 0, clientVersion: 0 }, change: { kind: 'publish', instructions: INSTRUCTIONS } });
  doesNotMatch(JSON.stringify(s), /When I say/i, 'the editor state never holds the original note');
  strictEqual(draftKey(d) === draftKey({ ...d, target: { ...d.target, agencyVersion: 1 } }), false);
  strictEqual(draftKey(d) === draftKey({ ...d, target: { ...d.target, phrase: 'other' } }), false);

  const calls: { url: string; method: string; body: string | null }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: (init.body as string) ?? null });
    return new Response('{"items":[]}', { status: 200 });
  }) as typeof fetch;
  try {
    await api.chatWorkflows(OWNER, 'agency');
    await api.chatWorkflowHistory({ expectedUserId: OWNER, clientId: null, phrase: PHRASE });
    await api.previewChatWorkflow(d);
    await api.publishChatWorkflow({ draft: d, confirmation: 'c', confirm: true });
  } finally {
    globalThis.fetch = original;
  }
  deepStrictEqual(calls.map(c => [c.method, c.url]), [
    ['GET', `/api/chat-workflows?expectedUserId=${OWNER}&scope=agency`], ['POST', '/api/chat-workflows/history'],
    ['POST', '/api/chat-workflows/preview'], ['POST', '/api/chat-workflows/publish'],
  ]);
  for (const c of calls) {
    doesNotMatch(c.url, /daily|analysis|bookings/i, 'no phrase or steps in URLs');
    doesNotMatch(c.body ?? '', /When I say|how were bookings/i, 'no note or example in bodies');
  }
  match(calls[3].body ?? '', /"confirm":true/);
});

test('the note card never auto-publishes and asks for manual editing when ambiguous', () => {
  const good = renderToStaticMarkup(<NoteCard text={NOTE} suggestion={parseWorkflowNote(NOTE)} ready onUse={() => {}} />);
  match(good, /Suggested phrase.*do daily analysis/);
  match(good, /<li[^>]*>Check cancellations<\/li>/);
  doesNotMatch(good, /Confirm|publish/i);
  const bad = renderToStaticMarkup(<NoteCard text="When I say do it, compare" suggestion={parseWorkflowNote('When I say do it, compare')} ready onUse={() => {}} />);
  match(bad, /Needs manual editing/);
  doesNotMatch(bad, /Use this phrase/);
});
