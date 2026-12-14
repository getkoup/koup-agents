import { doesNotMatch, deepStrictEqual, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PromptRevision } from '@koup-agents/contracts';
import { orderPrompts, promptCap, PromptDocument, promptLabel, PromptsPanel, promptStatus, type PromptEntry, type PromptsApi } from './PromptsEditor';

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
