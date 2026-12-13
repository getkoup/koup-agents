import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { agentTotals, matchesAgent, matchesType, sameAssignments, studioName, successRate } from './directory';

const analyst = {
  kind: 'ai', custom: false, id: 'account_analyst', name: 'Account Analyst',
  description: 'Checks spend', templateName: null, accessGroup: 'analyst', model: 'model-1',
} as const;

test('counts multiple AI instances independently of agents and excludes running cards for people and checks', () => {
  deepStrictEqual(agentTotals([
    { ...analyst, counts: { running: 3 } },
    { kind: 'ai', custom: false, counts: { running: 0 } },
    { kind: 'ai', custom: true, counts: { running: 2 } },
    { kind: 'human', custom: false, counts: { running: 4 } },
    { kind: 'code', custom: false, counts: { running: 1 } },
  ]), { total: 3, system: 2, custom: 1, instances: 5, active: 2 });
});

test('system and custom filters distinguish AI agents from other roles', () => {
  strictEqual(matchesType(analyst, 'system'), true);
  strictEqual(matchesType({ ...analyst, custom: true }, 'system'), false);
  strictEqual(matchesType({ ...analyst, custom: true }, 'ai'), true);
  strictEqual(matchesType({ ...analyst, custom: true }, 'custom'), true);
  strictEqual(matchesType({ kind: 'human', custom: false }, 'system'), false);
  strictEqual(matchesType({ kind: 'code', custom: false }, 'system'), false);
});

test('search combines words across names, team, template, model and role', () => {
  const agent = { ...analyst, custom: true, name: 'Quarterly', templateName: 'Budget', accessGroup: 'front' as const };
  strictEqual(matchesAgent(agent, '  QUARTERLY model-1   door budget custom  '), true);
  strictEqual(matchesAgent(agent, 'spend account_analyst'), true);
  strictEqual(matchesAgent(agent, 'quarterly missing'), false);
  strictEqual(matchesAgent(analyst, '  '), true);
});

test('personal coordinators share the Mother profile and are searchable by either name', () => {
  const coordinator = { ...analyst, id: 'mother', name: 'Mother' };
  strictEqual(studioName(coordinator), 'Personal coordinator');
  strictEqual(matchesAgent(coordinator, 'personal coordinator'), true);
  strictEqual(matchesAgent(coordinator, 'mother'), true);
  strictEqual(studioName(analyst), analyst.name);
});

test('success rate distinguishes an empty period from all failed attempts', () => {
  strictEqual(successRate({ succeededWeek: 0, unsuccessfulWeek: 0 }), '—');
  strictEqual(successRate({ succeededWeek: 0, unsuccessfulWeek: 2 }), '0%');
  strictEqual(successRate({ succeededWeek: 3, unsuccessfulWeek: 1 }), '75%');
  strictEqual(successRate({ succeededWeek: 5, unsuccessfulWeek: 0 }), '100%');
});

test('a skill search matches the labels in this account’s directory, including multi-word searches', () => {
  const agent = { ...analyst, tools: [{ label: 'Run standard reports' }] };
  strictEqual(matchesAgent(agent, 'reports analyst'), true);
  strictEqual(matchesAgent(agent, 'query data'), false);
  strictEqual(matchesAgent({ ...agent, tools: [] }, 'reports'), false);
});

test('a live directory detects assignments, revocations and renames without a card event', () => {
  const current = { ...analyst, enabled: true, myLevel: 1 } as const;
  const custom = { ...current, id: 'custom_metrics', name: 'Metrics' };
  const unassigned = { ...custom, myLevel: 0 } as const;
  const roster = [current, unassigned];
  strictEqual(sameAssignments([current], roster), true);
  strictEqual(sameAssignments([current, custom], roster), false);
  const refreshed = [current, custom];
  strictEqual(sameAssignments([custom, current], refreshed), true);
  strictEqual(sameAssignments([current], refreshed), false);
  strictEqual(sameAssignments([current, { ...custom, name: 'Reports' }], refreshed), false);
  strictEqual(sameAssignments([current, { ...custom, myLevel: 2 }], refreshed), false);
  strictEqual(sameAssignments([current, { ...custom, enabled: false }], refreshed), false);
});
