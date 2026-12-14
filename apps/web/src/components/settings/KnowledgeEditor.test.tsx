import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KnowledgeEntry } from '@koup-agents/contracts';
import { EntryEditor, EntryRow, formProblem, groupEntries, KnowledgePanel, knowledgeRequest, type KnowledgeApi } from './KnowledgeEditor';

/* All values are synthetic. */
const unused = new Proxy({}, { get: () => () => { throw new Error('rendering must not call the api'); } }) as KnowledgeApi;
const MANGO = '00000000-0000-4000-8000-0000000000c1';
const PEAR = '00000000-0000-4000-8000-0000000000c2';
const entry = (over: Partial<KnowledgeEntry>): KnowledgeEntry => ({
  entryId: '00000000-0000-4000-8000-0000000000e1', version: 2, clientId: null, title: 'Show rate', body: 'Showed bookings ÷ all bookings.', tags: ['bookings'],
  kind: 'definition', status: 'active', locked: false, origin: 'owner', restoredVersion: null, authorId: null, createdAt: '2026-12-01T10:00:00Z', ...over,
});

test('entries split into the client’s own, agency and retired ones', () => {
  const list = [
    entry({ entryId: 'a', clientId: null }),
    entry({ entryId: 'm', clientId: MANGO }),
    entry({ entryId: 'p', clientId: PEAR }),
    entry({ entryId: 'r', clientId: MANGO, status: 'retired' }),
    entry({ entryId: 'rp', clientId: PEAR, status: 'retired' }),
  ];
  const g = groupEntries(list, MANGO);
  deepStrictEqual([g.client.map(e => e.entryId), g.agency.map(e => e.entryId), g.retired.map(e => e.entryId)], [['m'], ['a'], ['r']]);
  const agency = groupEntries(list, null);
  deepStrictEqual([agency.client.length, agency.agency.map(e => e.entryId), agency.retired.length], [0, ['a'], 0]);
});

test('a new entry carries the scope; an edit carries its id, version and own scope', () => {
  deepStrictEqual(knowledgeRequest({ title: ' DM lead ', body: ' A DM conversation. ', kind: 'definition', tags: 'Leads, dm' }, MANGO, null),
    { client_id: MANGO, title: 'DM lead', body: 'A DM conversation.', kind: 'definition', tags: ['leads', 'dm'] });
  const editing = entry({ clientId: null, version: 5 });
  deepStrictEqual(knowledgeRequest({ title: 'Show rate', body: 'New.', kind: 'fact', tags: '' }, MANGO, editing),
    { entry_id: editing.entryId, base_version: 5, client_id: null, title: 'Show rate', body: 'New.', kind: 'fact', tags: [] });
  strictEqual(formProblem({ title: 'x', body: 'b', kind: 'fact', tags: '' }), 'Add a short title.');
  strictEqual(formProblem({ title: 'Title', body: ' ', kind: 'fact', tags: '' }), 'Write what agents should know.');
  strictEqual(formProblem({ title: 'Title', body: 'x'.repeat(8001), kind: 'fact', tags: '' }), 'This is too long.');
  strictEqual(formProblem({ title: 'Title', body: 'Body', kind: 'fact', tags: '' }), null);
});

test('locked entries are read-only and editable entries offer edit and retire', () => {
  const locked = renderToStaticMarkup(<EntryRow entry={entry({ locked: true })} client={unused} scope={null} editable={false} onChanged={() => {}} />);
  match(locked, /Locked/); match(locked, /History/); doesNotMatch(locked, />Edit</); doesNotMatch(locked, />Retire</);
  const open = renderToStaticMarkup(<EntryRow entry={entry({ clientId: MANGO })} client={unused} scope={MANGO} editable onChanged={() => {}} />);
  match(open, />Edit</); match(open, />Retire</); match(open, />Client</); match(open, /#bookings/); match(open, /v2/);
  const retired = renderToStaticMarkup(<EntryRow entry={entry({ status: 'retired' })} client={unused} scope={null} editable onChanged={() => {}} />);
  match(retired, /line-through/); doesNotMatch(retired, />Retire</);
});

test('the editor starts empty for a new entry and from the current version when editing', () => {
  const fresh = renderToStaticMarkup(<EntryEditor client={unused} scope={MANGO} entry={null} onCancel={() => {}} onSaved={() => {}} />);
  match(fresh, /New knowledge entry/); match(fresh, /Add entry/); match(fresh, /Add a short title\./); match(fresh, /disabled=""/);
  const edit = renderToStaticMarkup(<EntryEditor client={unused} scope={null} entry={entry({})} onCancel={() => {}} onSaved={() => {}} />);
  match(edit, /Edit Show rate/); match(edit, /Save version/); match(edit, /value="Show rate"/); match(edit, /value="bookings"/);
});

test('the panel loads without calling the api during render', () => {
  match(renderToStaticMarkup(<KnowledgePanel client={unused} clients={[]} canEdit={() => true} owner />), /aria-label="Loading"/);
});
