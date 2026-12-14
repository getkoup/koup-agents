import { doesNotMatch, deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PromptRevision } from '@koup-agents/contracts';
import { orderPrompts, promptCap, PromptDocument, promptLabel, PromptsPanel, promptStatus, PromptTest, TestAnswer, testAgents, type PromptEntry, type PromptsApi } from './PromptsEditor';
import { FailureNotice, lintSentence } from './intelligenceParts';

/* All values are synthetic. The api fails if anything tries to call it while rendering. */
const unused = new Proxy({}, { get: () => () => { throw new Error('rendering must not call the api'); } }) as PromptsApi;
const rev = (target: string, version: number, body: string, extra: Partial<PromptRevision> = {}): PromptRevision =>
  ({ target, version, body, restoredVersion: null, sourceProposalId: null, note: null, authorId: null, createdAt: '2026-12-01T10:00:00Z', ...extra });
const SHARED: PromptEntry = { target: '_shared', label: 'Shared prompt', head: rev('_shared', 3, 'Be brief.\nState the period.') };
const ANALYST: PromptEntry = { target: 'account_analyst', label: 'Account Analyst', head: null, fallbackTarget: '_shared' };
const MOTHER: PromptEntry = { target: 'mother', label: 'Mother', head: rev('mother', 1, 'Coordinate.') };

test('the shared prompt comes first and each prompt says which version it is on', () => {
  deepStrictEqual(orderPrompts([MOTHER, ANALYST, SHARED]).map(p => p.target), ['_shared', 'mother', 'account_analyst']);
  strictEqual(promptStatus(SHARED, [SHARED, ANALYST]), 'Version 3');
  strictEqual(promptStatus(ANALYST, [SHARED, ANALYST]), 'No own prompt yet · uses Shared prompt');
  strictEqual(promptStatus({ ...ANALYST, fallbackTarget: undefined }, [ANALYST]), 'No prompt yet');
  strictEqual(promptCap('_shared'), 12_000);
  strictEqual(promptCap('mother'), 12_000);
});

test('the panel shows a loading state first and never calls the api while rendering', () => {
  const html = renderToStaticMarkup(<PromptsPanel client={unused} editable />);
  match(html, /aria-label="Loading"/);
});

test('the Owner sees the text, its cap and review action; view only has no save', () => {
  const owner = renderToStaticMarkup(<PromptDocument entry={SHARED} all={[SHARED, ANALYST]} client={unused} editable onChanged={() => {}} onReload={() => {}} />);
  match(owner, /Prompt text/);
  match(owner, /Be brief\.\nState the period\./);
  match(owner, /27 of 12,000 characters/);
  match(owner, /Review change/);
  match(owner, /Saving runs a basic check/); match(owner, /it can miss a reworded instruction/);
  match(owner, /Version history|History/);
  const viewer = renderToStaticMarkup(<PromptDocument entry={SHARED} all={[SHARED]} client={unused} editable={false} onChanged={() => {}} onReload={() => {}} />);
  match(viewer, /Prompt text \(view only\)/);
  match(viewer, /readOnly=""|readonly=""/);
  doesNotMatch(viewer, /Review change/);
});

test('an agent without its own prompt says what it falls back to', () => {
  const html = renderToStaticMarkup(<PromptDocument entry={ANALYST} all={[SHARED, ANALYST]} client={unused} editable onChanged={() => {}} onReload={() => {}} />);
  match(html, /No own prompt yet · uses Shared prompt\. Your first save becomes version 1\./);
});

test('the coordinator prompt is listed under the name the rest of the app uses, not its internal one', () => {
  strictEqual(promptLabel(MOTHER), 'Personal coordinator');
  strictEqual(promptLabel(ANALYST), 'Account Analyst');
  strictEqual(promptLabel(SHARED), 'Shared prompt');
});

const CLIENT = { id: '00000000-0000-4000-8000-0000000000c1', ordinal: 1, name: 'Mango Dental' } as never;

test('the Owner can test the text in the editor; view only cannot', () => {
  const owner = renderToStaticMarkup(<PromptDocument entry={SHARED} all={[SHARED, ANALYST, MOTHER]} client={unused} editable clients={[CLIENT]} onChanged={() => {}} onReload={() => {}} />);
  match(owner, /aria-label="Test this prompt"/);
  match(owner, /Nothing is saved, posted to a chat or learned from/);
  match(owner, /No client/);
  match(owner, /#1 · Mango Dental/);
  match(owner, /Run test/);
  const viewer = renderToStaticMarkup(<PromptDocument entry={SHARED} all={[SHARED]} client={unused} editable={false} onChanged={() => {}} onReload={() => {}} />);
  doesNotMatch(viewer, /Test this prompt/);
});

test('the shared prompt is tested on an agent the Owner picks, the coordinator first; an agent prompt on that agent', () => {
  deepStrictEqual(testAgents(SHARED, [SHARED, ANALYST, MOTHER]).map(a => a.target), ['mother', 'account_analyst']);
  deepStrictEqual(testAgents(ANALYST, [SHARED, ANALYST, MOTHER]).map(a => a.target), ['account_analyst']);
  const shared = renderToStaticMarkup(<PromptTest entry={SHARED} all={[SHARED, ANALYST, MOTHER]} draft="Be brief." client={unused} clients={[]} />);
  match(shared, /Agent/);
  match(shared, /Personal coordinator/);
  const agent = renderToStaticMarkup(<PromptTest entry={ANALYST} all={[SHARED, ANALYST, MOTHER]} draft="Be brief." client={unused} clients={[]} />);
  doesNotMatch(agent, />Agent</);
  // Nothing to test without a question and a prompt.
  match(agent, /<button[^>]*disabled=""[^>]*>(<[^>]*>)*Run test/);
  const empty = renderToStaticMarkup(<PromptTest entry={ANALYST} all={[ANALYST]} draft="" client={unused} clients={[]} />);
  match(empty, /Write a prompt to test it\./);
});

test('a lint refusal reads as plain sentences, never as internal check names', () => {
  strictEqual(lintSentence({ rule: 'widen_access', message: '' }), 'The text cannot give access to clients. Access comes from each person’s grants.');
  strictEqual(lintSentence({ rule: 'something_new', message: '' }), 'This text is not allowed here.');
  const html = renderToStaticMarkup(<FailureNotice blockingTitle="Not tested. Fix these first." failure={{ ok: false, kind: 'lint', message: 'x',
    issues: [{ rule: 'widen_access', message: 'The prompt cannot give access to clients.', excerpt: 'you may use any client' }, { rule: 'hide_gaps', message: '' }] }} />);
  match(html, /Not tested\. Fix these first\./);
  match(html, /The prompt cannot give access to clients\./);
  match(html, /The text cannot ask agents to hide missing data\./);
  doesNotMatch(html, /widen_access|hide_gaps/);
});

test('a test answer is shown as formatted Markdown, not as raw marks', () => {
  const html = renderToStaticMarkup(<TestAnswer answer={'Mango recorded **14 bookings**.\n\n| Campaign | Spend |\n| --- | --- |\n| Search | $120 |'} />);
  match(html, /<strong>14 bookings<\/strong>/);
  match(html, /<table/);
  doesNotMatch(html, /\*\*|\| ---/);
});
