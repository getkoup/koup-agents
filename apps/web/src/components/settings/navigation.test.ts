import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { searchSections, visibleSections } from './navigation';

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
  for (const [query, expected] of [['shared instructions', 'agents'], ['personal instructions', 'personal'], ['team suggestion history', 'personal'], ['data freshness', 'about'], ['client permissions', 'people']]) {
    deepStrictEqual(searchSections(visible, query).map((s) => s.id), [expected]);
  }
});
