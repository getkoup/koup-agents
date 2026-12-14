import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { openSection, SECTION_ALIASES, searchSections, visibleSections } from './navigation';

test('member searches stay inside their personal and read-only settings', () => {
  const visible = visibleSections(false, false);
  deepStrictEqual(searchSections(visible, 'connections'), []);
  deepStrictEqual(searchSections(visible, 'audit'), []);
  deepStrictEqual(searchSections(visible, 'daily review'), []);
  strictEqual(visible.find((s) => s.id === 'people')?.label, 'My access');
  strictEqual(visible.find((s) => s.id === 'agents')?.label, 'My specialists');
});

test('admins find connections and schedules while audit stays owner-only', () => {
  const admin = visibleSections(true, false);
  deepStrictEqual(searchSections(admin, '  DATA   accounts ').map((s) => s.id), ['connections']);
  deepStrictEqual(searchSections(admin, 'daily review').map((s) => s.id), ['daily']);
  deepStrictEqual(searchSections(admin, 'audit'), []);
  deepStrictEqual(searchSections(visibleSections(true, true), 'audit').map((s) => s.id), ['audit']);
});

test('search distinguishes shared rules from personal instructions and data status', () => {
  const visible = visibleSections(true, true);
  for (const [query, expected] of [['shared instructions', 'prompts'], ['models tools handoffs', 'agents'], ['client overrides', 'rules'], ['business definitions', 'knowledge'], ['approve decline undo', 'learning'], ['personal instructions', 'personal'], ['team suggestion history', 'personal'], ['data freshness', 'about'], ['client permissions', 'people']]) {
    deepStrictEqual(searchSections(visible, query).map((s) => s.id), [expected]);
  }
});

test('members see none of the intelligence settings, admins see knowledge, rules and their learning inbox, the Owner sees all', () => {
  const ids = (admin: boolean, owner: boolean) => visibleSections(admin, owner).map(s => s.id);
  for (const id of ['prompts', 'knowledge', 'rules', 'learning'] as const) strictEqual(ids(false, false).includes(id), false, id);
  deepStrictEqual(['prompts', 'knowledge', 'rules', 'learning'].filter(id => ids(true, false).includes(id as never)), ['knowledge', 'rules', 'learning']);
  deepStrictEqual(['prompts', 'knowledge', 'rules', 'learning'].filter(id => ids(true, true).includes(id as never)), ['prompts', 'knowledge', 'rules', 'learning']);
});

test('the old reporting rules page is gone and its links land on About', () => {
  const all = visibleSections(true, true).map(s => s.id as string);
  strictEqual(all.includes('metrics'), false);
  strictEqual(SECTION_ALIASES.metrics, 'about');
  deepStrictEqual(searchSections(visibleSections(true, true), 'how reports count').map(s => s.id), ['about']);
});

test('a settings URL that is unknown or not open to this person falls back to Account and says so', () => {
  const member = visibleSections(false, false);
  deepStrictEqual(openSection(member, 'prompts'), { id: 'account', refused: true });
  deepStrictEqual(openSection(member, 'no-such-page'), { id: 'account', refused: true });
  deepStrictEqual(openSection(member, 'people'), { id: 'people', refused: false });
  deepStrictEqual(openSection(member, undefined), { id: 'account', refused: false });
  deepStrictEqual(openSection(visibleSections(true, true), 'metrics'), { id: 'about', refused: false });
  deepStrictEqual(openSection(visibleSections(true, false), 'learning'), { id: 'learning', refused: false });
  deepStrictEqual(openSection(visibleSections(true, false), 'audit'), { id: 'account', refused: true });
});
