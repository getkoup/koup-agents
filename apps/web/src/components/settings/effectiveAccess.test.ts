import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import type { EffectiveAccess } from '@koup-agents/contracts';
import { clientAccess, reportSkills } from './effectiveAccess';

const skill = (tool: string) => ({ tool, label: tool });
const analyst = { id: 'account_analyst', name: 'Analyst', level: 1, kind: 'ai', skills: [skill('report')] } as const;
const access: EffectiveAccess = {
  active: true, manageClients: false, assignGroups: false, approvalPower: 'none', directBookingSkill: true,
  specialists: [{ ...analyst, skills: [...analyst.skills] }],
  clients: [
    { ordinal: 1, name: 'GHL only', coverage: { ghl: 'complete', meta: 'incomplete', attribution: false, metaSpend: false } },
    { ordinal: 2, name: 'Meta only', coverage: { ghl: 'disabled', meta: 'complete', attribution: false, metaSpend: true } },
    { ordinal: 3, name: 'Unknown', coverage: null },
  ],
};

test('direct bookings require a current client, full GHL, the dedicated skill and Analyst reports, independent of queries', () => {
  const permitted = clientAccess(access, 1);
  strictEqual(permitted.directBlocker, null);
  strictEqual(permitted.bookings, true);
  deepStrictEqual(permitted.contacts, []);
  deepStrictEqual(permitted.queries, []);
  strictEqual(clientAccess(access, 2).directBlocker, 'ghl');
  strictEqual(clientAccess(access, 3).directBlocker, 'unknown');
  strictEqual(clientAccess({ ...access, directBookingSkill: false }, 1).directBlocker, 'skill');
  for (const change of [{ active: false }, { clients: [], manageClients: true, assignGroups: true }]) {
    const denied = clientAccess({ ...access, ...change }, 1);
    strictEqual(denied.directBlocker, 'client');
    deepStrictEqual(denied.reports, []);
  }
  const other = { ...analyst, id: 'sales_manager', skills: [skill('report'), skill('query_data')] };
  const restricted = clientAccess({ ...access, specialists: [other, { ...analyst, skills: [skill('query_data')] }] }, 1);
  strictEqual(restricted.directBlocker, 'analyst');
  strictEqual(restricted.bookings, true);
  deepStrictEqual(restricted.contacts, [other]);
});

test('record details require both skills on one specialist and the corresponding client source', () => {
  const queryOnly = { ...analyst, id: 'custom_query', skills: [skill('query_data')] };
  const split = clientAccess({ ...access, specialists: [...access.specialists, queryOnly] }, 1);
  deepStrictEqual(split.queries, [queryOnly]);
  deepStrictEqual(split.contacts, []);
  const both = { ...analyst, skills: [skill('report'), skill('query_data')] };
  const current = { ...access, specialists: [both] };
  deepStrictEqual(clientAccess(current, 1).contacts, [both]);
  deepStrictEqual(clientAccess(current, 1).adRecords, []);
  deepStrictEqual(clientAccess(current, 2).contacts, []);
  deepStrictEqual(clientAccess(current, 2).adRecords, [both]);
  deepStrictEqual(clientAccess(current, 3).adRecords, []);
  strictEqual(clientAccess(current, 1).leadQuality, false);
  strictEqual(clientAccess({ ...current, clients: [{ ordinal: 1, name: 'All', coverage: {
    ghl: 'complete', meta: 'complete', attribution: false, metaSpend: false,
  } }] }, 1).leadQuality, true);
});

test('attribution needs supported spend and full coverage, and upload reports have their own specialist rule', () => {
  const coverage = { ghl: 'complete', meta: 'complete', attribution: true, metaSpend: true } as const;
  const client = { ordinal: 1, name: 'Assigned', coverage };
  const current = { ...access, clients: [client] };
  strictEqual(clientAccess(current, 1).attribution, true);
  strictEqual(clientAccess(current, 1).uploadSkill, false);
  for (const gap of [{ attribution: false }, { metaSpend: null }, { metaSpend: false }]) {
    const partial = clientAccess({ ...current, clients: [{ ...client, coverage: { ...coverage, ...gap } }] }, 1);
    strictEqual(partial.attribution, false);
    strictEqual(partial.directBlocker, null);
  }
  for (const id of ['creative_head', 'meta_manager']) {
    const specialist = { ...analyst, id, skills: [skill('report')] };
    strictEqual(clientAccess({ ...current, specialists: [specialist] }, 1).uploadSkill, true);
    strictEqual(clientAccess({ ...current, specialists: [{ ...specialist, skills: [skill('query_data')] }] }, 1).uploadSkill, false);
  }
});

test('report and query explanations use only the specialist’s granted skills', () => {
  const explain = (...tools: string[]) => reportSkills({ ...analyst, skills: tools.map(skill) });
  strictEqual(explain('report', 'query_data'), 'both');
  strictEqual(explain('report'), 'reports');
  strictEqual(explain('query_data'), 'queries');
  strictEqual(explain('describe_data', 'booking_counts'), 'neither');
  strictEqual(explain(), 'neither');
  strictEqual(reportSkills({ ...analyst, level: 0, skills: [skill('report')] }), 'neither');
});
