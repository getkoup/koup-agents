import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import { agentChoice } from './agentChoice';

test('only a different agent in a pinned chat starts a separate conversation', () => {
  equal(agentChoice(null, 'meta_manager'), { agentId: 'meta_manager' });
  equal(agentChoice(null, 'mother'), { agentId: 'mother' });
  equal(agentChoice('meta_manager', 'meta_manager'), { agentId: 'meta_manager' });
  equal(agentChoice('meta_manager', 'mother'), { href: '/' });
  equal(agentChoice('mother', 'account_analyst'), { href: '/?agent=account_analyst' });
  equal(agentChoice('meta_manager', 'custom_team&card=1'), { href: '/?agent=custom_team%26card%3D1' });
});
