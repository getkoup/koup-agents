import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Client, LearningProposal, PromptsListResponse } from '@koup-agents/contracts';
import {
  editedPayload, editFrom, LearningPanel, previewProposal, ProposalCard, proposalTitle, promptPatch, type LearningApi,
} from './LearningInbox';

/* All values are synthetic. */
const unused = new Proxy({}, { get: () => () => { throw new Error('rendering must not call the api'); } }) as LearningApi;
const MANGO = '00000000-0000-4000-8000-0000000000c1';
const clients: Client[] = [{ id: MANGO, ordinal: 1, name: 'Mango', currency: 'USD', serviceAreaCities: [] }];
const prompts: PromptsListResponse['prompts'] = [{ target: '_shared', label: 'Shared prompt', head: {
  target: '_shared', version: 4, body: 'Be brief.\nUse tables.', restoredVersion: null, sourceProposalId: null, note: null, authorId: null, createdAt: '2026-12-01T10:00:00Z',
} }];
const proposal = (over: Partial<LearningProposal>): LearningProposal => ({
  id: '00000000-0000-4000-8000-0000000000f1', target: 'prompt', action: 'update', targetKey: '_shared', clientId: null, baseVersion: 4,
  payload: { target: '_shared', body_patch: { find: 'Use tables.', replace: 'Use tables for every number.' } },
  reason: 'The user asked for tables twice.', conversationId: null, sourceMessageId: null, proposedByAgentId: 'mother', proposedForUserId: '00000000-0000-4000-8000-000000000001',
  status: 'pending', decidedBy: null, decidedAt: null, declineNote: null, applied: null, undoneBy: null, undoneAt: null, createdAt: '2026-12-02T10:00:00Z', ...over,
});
const KNOWLEDGE = proposal({ target: 'knowledge', action: 'create', targetKey: null, clientId: MANGO, baseVersion: null,
  payload: { title: 'DM lead', body: 'A lead from a DM conversation.', kind: 'definition', tags: ['leads'] }, reason: 'Corrected twice.' });
const RULE = proposal({ target: 'rule', action: 'update', targetKey: 'answer.collections_first', baseVersion: 2,
  payload: { kind: 'answer', title: 'Collections first', applies_when: 'a report shows value', instruction: 'Show collections first.' } });

test('prompt proposals preview the patched prompt and refuse a patch whose text is gone', () => {
  deepStrictEqual(promptPatch(proposal({}).payload), { find: 'Use tables.', replace: 'Use tables for every number.' });
  deepStrictEqual(promptPatch({ body_patch: { append: 'Say the period.' } }), { append: 'Say the period.' });
  strictEqual(promptPatch({ body_patch: 'nonsense' }), null);
  deepStrictEqual(previewProposal(proposal({}), 'Be brief.\nUse tables.'), { before: 'Be brief.\nUse tables.', after: 'Be brief.\nUse tables for every number.', problem: null });
  const gone = previewProposal(proposal({}), 'Be brief.');
  strictEqual(gone.after, 'Be brief.');
  strictEqual(typeof gone.problem, 'string');
});

test('knowledge and rule proposals compare against the current version, creates against nothing', () => {
  const k = previewProposal(KNOWLEDGE, null);
  strictEqual(k.before, '');
  match(k.after, /Title: DM lead/); match(k.after, /Tags: leads/); match(k.after, /A lead from a DM conversation\./);
  const r = previewProposal(RULE, 'Title: Collections first\nApplies when: old\nInstruction:\nOld.');
  match(r.before, /Old\./); match(r.after, /Instruction:\nShow collections first\./);
  const retire = previewProposal(proposal({ target: 'rule', action: 'retire', payload: {} }), 'Title: X');
  deepStrictEqual([retire.before, retire.after, retire.problem], ['Title: X', '', null]);
});

test('approve with edits changes only the editable fields and keeps the rest as proposed', () => {
  const p = proposal({});
  const e = editFrom(p);
  strictEqual(e.replace, 'Use tables for every number.');
  deepStrictEqual(editedPayload(p, { ...e, replace: 'Use tables for numbers.' }), { target: '_shared', body_patch: { find: 'Use tables.', replace: 'Use tables for numbers.' } });
  const k = editFrom(KNOWLEDGE);
  deepStrictEqual(editedPayload(KNOWLEDGE, { ...k, title: ' DM lead ', tags: 'Leads, DM' }), { title: 'DM lead', body: 'A lead from a DM conversation.', kind: 'definition', tags: ['leads', 'dm'] });
  const calc = proposal({ target: 'rule', action: 'create', payload: { kind: 'calculation', title: 'cpb', applies_when: 'asked', params: { metric: 'cost_per_booking' } } });
  deepStrictEqual(editedPayload(calc, { ...editFrom(calc), appliesWhen: 'someone asks' }), { kind: 'calculation', title: 'cpb', applies_when: 'someone asks', params: { metric: 'cost_per_booking' } });
  strictEqual(proposalTitle(p, prompts), 'Shared prompt');
  strictEqual(proposalTitle(KNOWLEDGE, null), 'DM lead');
});

test('a pending proposal shows its reason, change and decisions', () => {
  const html = renderToStaticMarkup(<ProposalCard proposal={proposal({})} client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  match(html, /Change prompt/); match(html, /Shared prompt/); match(html, /The user asked for tables twice\./); match(html, /Waiting for you/);
  match(html, /Use tables for every number\./); match(html, /Approve/); match(html, /Decline…/); match(html, />Edit</);
  match(html, /Agency · proposed by/);
  const stale = renderToStaticMarkup(<ProposalCard proposal={proposal({ payload: { target: '_shared', body_patch: { find: 'Gone text', replace: 'x' } } })} client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  match(stale, /Edit the change so it applies to the current prompt, or decline it\./);
  const k = renderToStaticMarkup(<ProposalCard proposal={KNOWLEDGE} client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  match(k, /Add knowledge/); match(k, /Mango · proposed by/); match(k, /Nothing yet/);
});

test('approved proposals offer undo; declined, undone and read-only ones offer nothing', () => {
  const approved = renderToStaticMarkup(<ProposalCard proposal={proposal({ status: 'approved', decidedAt: '2026-12-03T10:00:00Z', applied: { table: 'prompt_revision', key: '_shared', client_id: null, version: 5 } })}
    client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  match(approved, /Approved/); match(approved, />Undo</); match(approved, /wrote version 5/); doesNotMatch(approved, /Decline…/);
  for (const status of ['declined', 'undone', 'stale'] as const) {
    const html = renderToStaticMarkup(<ProposalCard proposal={proposal({ status, decidedAt: '2026-12-03T10:00:00Z' })} client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
    doesNotMatch(html, />Approve</); doesNotMatch(html, />Undo</);
  }
  const viewing = renderToStaticMarkup(<ProposalCard proposal={proposal({})} client={unused} clients={clients} prompts={prompts} readOnly onDecided={() => {}} />);
  doesNotMatch(viewing, />Approve</);
});

test('the inbox loads without calling the api during render and offers every status', () => {
  const html = renderToStaticMarkup(<LearningPanel client={unused} clients={clients} readOnly={false} />);
  match(html, /aria-label="Loading"/);
  for (const label of ['Pending', 'Approved', 'Undone', 'Declined', 'Out of date']) match(html, new RegExp(label));
});

test('a declined proposal shows the reason it was declined, when one was given', () => {
  const withNote = renderToStaticMarkup(<ProposalCard proposal={proposal({ status: 'declined', decidedAt: '2026-12-03T10:00:00Z', declineNote: 'Already covered by the shared prompt' })}
    client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  match(withNote, /Reason for declining: <\/span>Already covered by the shared prompt/);
  const without = renderToStaticMarkup(<ProposalCard proposal={proposal({ status: 'declined', decidedAt: '2026-12-03T10:00:00Z' })}
    client={unused} clients={clients} prompts={prompts} readOnly={false} onDecided={() => {}} />);
  doesNotMatch(without, /Reason for declining/);
});
