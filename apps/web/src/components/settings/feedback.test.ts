import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { canSuggest, proposalFor } from './feedback';

const assigned = { id: 'custom_example', kind: 'ai', accessGroup: 'analyst', enabled: true, myLevel: 1 } as const;

test('a shared draft targets an assigned specialist and contains only intentional proposal text', () => {
  deepStrictEqual(proposalFor([assigned], assigned.id, '  Show totals.  '), { agentId: assigned.id, text: 'Show totals.' });
  strictEqual(proposalFor([assigned], assigned.id, ' Hi! '), null);
  strictEqual(proposalFor([assigned], assigned.id, 'x'.repeat(1001)), null);
  strictEqual(proposalFor([assigned], assigned.id, 'x'.repeat(1000))?.text.length, 1000);
});

test('a stale link or a withdrawn grant cannot direct feedback to another specialist', () => {
  const others = [{ ...assigned, id: 'account_analyst' }] as const;
  for (const agent of [
    { ...assigned, id: 'mother' }, { ...assigned, kind: 'human' }, { ...assigned, kind: 'code' },
    { ...assigned, accessGroup: null }, { ...assigned, enabled: false }, { ...assigned, myLevel: 0 },
  ] as const) {
    strictEqual(canSuggest(agent), false);
    strictEqual(proposalFor([agent, ...others], agent.id, 'Show totals.'), null);
  }
});
