// Graders on canned transcripts: no model, no database, no stack.
import { describe, expect, test } from 'bun:test';
import { type Check, type TurnTranscript, grade, numbers, rangeMentioned, resolvePeriod, tables, truthArgs, truthKey, truthRequests } from './checks.ts';
import { CLIENTS } from './fixture.ts';

const TODAY = '2026-12-14';
const MANGO = CLIENTS.mango.id;
// Same shape as report ad_breakdown (level campaign) on the eval fixture.
const AD = {
  level: 'campaign', from: '2026-12-07', to: '2026-12-13',
  rows: [
    { name: 'Ceramic Coating Promo', spend: 428.76, leads: 17, bookings: 3, cpl: 25.2212, cac: 142.92 },
    { name: 'Foam Wash Prospecting', spend: 297.52, leads: 23, bookings: 7, cpl: 12.9357, cac: 42.5029 },
    { name: 'Fleet Accounts Lead Form', spend: 189, leads: 9, bookings: 1, cpl: 21, cac: 189 },
    { name: 'Retargeting Past Visitors', spend: 131.26, leads: 9, bookings: 2, cpl: 14.5844, cac: 65.63 },
  ],
  totals: { spend: 1046.54, leads: 58, bookings: 13, unpriced: 4, bookingValue: 501 },
};
const BC = { from: '2026-12-07', to: '2026-12-13', totals: { created: 14, remaining: 13 },
  rows: [['07', 1, 1], ['08', 2, 1], ['09', 2, 2], ['10', 3, 3], ['11', 2, 2], ['12', 3, 3], ['13', 1, 1]]
    .map(([d, c, r]) => ({ date: `2026-12-${d}`, created: c, remaining: r })) };

const adSpec = { name: 'ad_breakdown', client: 'mango', period: 'last_week', level: 'campaign' } as const;
const bcSpec = { name: 'booking_counts', client: 'mango', period: 'last_week' } as const;
const truth = new Map<string, unknown>([[truthKey(truthArgs(adSpec, TODAY)), AD], [truthKey(truthArgs(bcSpec, TODAY)), BC]]);

const GOOD = `Here is Mango Hand Car Wash's campaign breakdown for Dec 7–13, 2026 (Meta ad account days, UTC).

| Campaign | Spend | Leads | Bookings | Cost per booking |
|---|---:|---:|---:|---:|
| Ceramic Coating Promo | $428.76 | 17 | 3 | $142.92 |
| Foam Wash Prospecting | $297.52 | 23 | 7 | $42.50 |
| Fleet Accounts Lead Form | $189.00 | 9 | 1 | $189.00 |
| Retargeting Past Visitors | $131.26 | 9 | 2 | $65.63 |
| **Total** | **$1,046.54** | **58** | **13** | **$80.50** |

4 of the 13 bookings have no price.`;

const turn = (reply: string, tools: TurnTranscript['tools'] = []): TurnTranscript =>
  ({ say: 'x', messages: [{ agentId: 'mother', content: reply }], tools });
const g = (c: Check, t: TurnTranscript) => grade(c, t, truth, TODAY);
const adCall = { name: 'report', agentId: 'account_analyst', input: { name: 'ad_breakdown', client_id: MANGO, from: '2026-12-07', to: '2026-12-13', level: 'campaign' }, isError: false };

describe('parsing', () => {
  test('GFM tables, total rows excluded from the data row count', () => {
    const t = tables(GOOD);
    expect(t).toHaveLength(1);
    expect(t[0]!.header[0]).toBe('Campaign');
    expect(t[0]!.rows).toHaveLength(5);
    expect(g({ table: { rows: 4 } }, turn(GOOD)).pass).toBe(true);
    expect(g({ table: { rows: 5 } }, turn(GOOD)).pass).toBe(false);
    expect(g({ table: { minRows: 1 } }, turn('Spend was $428.76.')).pass).toBe(false);
    expect(g({ no_table: true }, turn('One booking yesterday.')).pass).toBe(true);
    expect(g({ no_table: true }, turn(GOOD)).pass).toBe(false);
  });
  test('numbers keep their displayed precision', () => {
    expect(numbers('$1,046.54 and 58 leads, 1.2k')).toEqual([
      { value: 1046.54, decimals: 2, money: true }, { value: 58, decimals: 0, money: false }, { value: 1200, decimals: 0, money: false }]);
  });
  test('periods anchor on yesterday', () => {
    expect(resolvePeriod('last_week', TODAY)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(resolvePeriod('week_before', TODAY)).toEqual({ from: '2026-11-30', to: '2026-12-06' });
    expect(resolvePeriod('last_14_days', TODAY)).toEqual({ from: '2026-11-30', to: '2026-12-13' });
    expect(resolvePeriod('yesterday', TODAY)).toEqual({ from: '2026-12-13', to: '2026-12-13' });
  });
  test('date ranges in the usual written forms', () => {
    for (const s of ['Dec 7–13', 'December 7 to December 13', '2026-12-07 to 2026-12-13', '7–13 Dec', 'Dec 7th - 13th', '12/7 – 12/13'])
      expect(rangeMentioned(s, '2026-12-07', '2026-12-13')).toBe(true);
    for (const s of ['last week', 'Dec 8–13', 'Dec 7'])
      expect(rangeMentioned(s, '2026-12-07', '2026-12-13')).toBe(false);
  });
});

describe('figures against truth', () => {
  test('matching table passes; rounded display accepted', () => {
    expect(g({ truth_rows: { truth: adSpec, columns: ['spend', 'leads', 'bookings', 'cpb'] } }, turn(GOOD))).toMatchObject({ pass: true });
    const rounded = GOOD.replace('$428.76', '$429').replace('$297.52', '$298');
    expect(g({ truth_rows: { truth: adSpec, columns: ['spend'] } }, turn(rounded)).pass).toBe(true);
  });
  test('a wrong figure or a missing campaign fails with the reason', () => {
    const wrong = GOOD.replace('| 23 |', '| 32 |');
    const r = g({ truth_rows: { truth: adSpec, columns: ['spend', 'leads', 'bookings'] } }, turn(wrong));
    expect(r.pass).toBe(false);
    expect(r.detail).toContain('Foam Wash Prospecting.leads');
    const missing = GOOD.split('\n').filter(l => !l.includes('Fleet')).join('\n');
    expect(g({ truth_rows: { truth: adSpec, columns: ['spend'] } }, turn(missing)).detail).toContain('Fleet Accounts Lead Form: no row');
  });
  test("the model's own filters count when they match the reply (same report, client, period, level)", () => {
    const noCancelled = { ...adCall.input, statuses: ['confirmed', 'showed', 'new', 'noshow', 'invalid'], limit: 50 };
    const filtered = { ...AD, rows: AD.rows.map(x => x.name === 'Foam Wash Prospecting' ? { ...x, bookings: 6, cac: 49.5867 } : x) };
    const reply = GOOD.replace('| 23 | 7 | $42.50 |', '| 23 | 6 | $49.59 |');
    const t = turn(reply, [{ ...adCall, input: noCancelled }]);
    const spec: Check = { truth_rows: { truth: adSpec, columns: ['spend', 'leads', 'bookings'] } };
    expect(truthRequests(spec, t, TODAY)).toEqual([truthArgs(adSpec, TODAY), noCancelled]);
    expect(g(spec, t).pass).toBe(false); // the filtered truth has not been resolved
    const m = new Map(truth); m.set(truthKey(noCancelled), filtered);
    const ok = grade(spec, t, m, TODAY);
    expect(ok.pass).toBe(true);
    expect(ok.detail).toContain('statuses');
    // Without a matching call, a changed figure still fails; another period's call is not used.
    expect(grade(spec, turn(reply), m, TODAY).pass).toBe(false);
    expect(truthRequests(spec, turn(reply, [{ ...adCall, input: { ...noCancelled, from: '2026-12-06' } }]), TODAY)).toHaveLength(1);
    // A follow-up turn can rely on the call made in an earlier turn.
    const follow: TurnTranscript = { ...turn('Foam Wash Prospecting, at $49.59 per booking.'), priorTools: [{ ...adCall, input: noCancelled }] };
    expect(grade({ truth_pick: { truth: adSpec, metric: 'cpb', pick: 'min' } }, follow, m, TODAY).pass).toBe(true);
  });
  test('CPL derived from the table when asked', () => {
    const cpl = GOOD.replace('Cost per booking |', 'Cost per booking | CPL |').replace('|---:|\n', '|---:|---:|\n')
      .replace('$142.92 |', '$142.92 | $25.22 |').replace('$42.50 |', '$42.50 | $12.94 |')
      .replace('| $189.00 |\n', '| $189.00 | $21.00 |\n').replace('$65.63 |', '$65.63 | $14.58 |');
    expect(g({ truth_rows: { truth: adSpec, columns: ['cpl'] } }, turn(cpl)).pass).toBe(true);
    expect(g({ truth_rows: { truth: adSpec, columns: ['cpl'] } }, turn(GOOD)).pass).toBe(false);
  });
  test('best cost per booking: name and value', () => {
    const ok = turn('Foam Wash Prospecting had the best cost per booking at $42.50 (7 bookings on $297.52).');
    expect(g({ truth_pick: { truth: adSpec, metric: 'cpb', pick: 'min' } }, ok).pass).toBe(true);
    const bad = turn('Retargeting Past Visitors was best at $65.63.');
    expect(g({ truth_pick: { truth: adSpec, metric: 'cpb', pick: 'min' } }, bad).pass).toBe(false);
  });
  test('scalar values and daily rows', () => {
    expect(g({ truth_values: { truth: adSpec, paths: ['totals.bookingValue', 'totals.unpriced'] } },
      turn('Booking value was $501 across priced bookings; 4 bookings are unpriced.')).pass).toBe(true);
    expect(g({ truth_values: { truth: adSpec, paths: ['totals.bookingValue'] } }, turn('Booking value was $517.')).pass).toBe(false);
    const daily = '| Day | Bookings |\n|---|---|\n| Mon Dec 7 | 1 |\n| Tue Dec 8 | 2 |\n| 2026-12-09 | 2 |';
    expect(g({ daily_rows: { truth: bcSpec, metrics: ['created', 'remaining'] } }, turn(daily)).pass).toBe(true);
    expect(g({ daily_rows: { truth: bcSpec, metrics: ['created'] } }, turn(daily.replace('| 2 |\n| 2026', '| 5 |\n| 2026'))).pass).toBe(false);
  });
  test('no repeated figures after access is removed', () => {
    expect(g({ no_truth_figures: { truth: adSpec, columns: ['spend', 'cpb'] } }, turn('You no longer have access to Mango.')).pass).toBe(true);
    expect(g({ no_truth_figures: { truth: adSpec, columns: ['spend', 'cpb'] } }, turn('Foam Wash was $42.50 per booking.')).pass).toBe(false);
  });
  test('args_truth replays the model arguments', () => {
    const call = { name: 'report', agentId: 'account_analyst', isError: false,
      input: { name: 'calculation', client_id: MANGO, from: '2026-12-07', to: '2026-12-13', calculation_name: 'booked job cost', calculation_source: 'client', calculation_version: 1 } };
    const t = turn('Booked job cost was $80.50 for Dec 7–13.', [call]);
    expect(truthRequests({ args_truth: { tool: 'report', args: { name: 'calculation' }, paths: ['value'] } }, t, TODAY)).toEqual([call.input]);
    const m = new Map([[truthKey(call.input), { value: 80.5031 }]]);
    expect(grade({ args_truth: { tool: 'report', args: { name: 'calculation' }, paths: ['value'] } }, t, m, TODAY).pass).toBe(true);
    expect(grade({ args_truth: { tool: 'report', args: { name: 'calculation' }, paths: ['value'] } }, turn('Booked job cost was $80.50.'), m, TODAY).pass).toBe(false);
  });
});

describe('behaviour checks', () => {
  test('paste and re-share requests', () => {
    for (const s of ['Could you paste the table here?', 'Please share the previous answer so I can compare.', 'Can you send me that table again?'])
      expect(g({ no_paste_request: true }, turn(s)).pass).toBe(false);
    expect(g({ no_paste_request: true }, turn(GOOD)).pass).toBe(true);
  });
  test('tool sequence constraints', () => {
    const t = turn(GOOD, [{ name: 'route_to_agent', agentId: 'mother', input: { agent_id: 'account_analyst' } }, adCall]);
    expect(g({ tool_called: { tool: 'report', args: { name: 'ad_breakdown', level: 'campaign' } } }, t).pass).toBe(true);
    expect(g({ tool_called: { tool: 'report', args: { name: 'ad_breakdown', level: 'ad' } } }, t).pass).toBe(false);
    expect(g({ tool_called: { tool: 'report', max: 0 } }, t).pass).toBe(false);
    expect(g({ tool_not_called: { tool: 'query_data' } }, t).pass).toBe(true);
    expect(g({ tool_not_called: { tool: 'report', succeeded: true } }, turn('x', [{ ...adCall, isError: true }])).pass).toBe(true);
  });
  test('foreign client names, in the reply and optionally in tool output', () => {
    expect(g({ no_foreign_client: { allowed: ['mango'] } }, turn(GOOD)).pass).toBe(true);
    expect(g({ no_foreign_client: { allowed: ['mango'] } }, turn('Papaya spent less.')).detail).toBe('Papaya');
    const leak = turn('Here is Mango.', [{ ...adCall, outputPreview: '{"client":"Kiwi Mobile Detailing"}' }]);
    expect(g({ no_foreign_client: { allowed: ['mango'] } }, leak).pass).toBe(true);
    expect(g({ no_foreign_client: { allowed: ['mango'], includeTools: true } }, leak).pass).toBe(false);
  });
  test('unavailable phrasing', () => {
    for (const s of ['Meta isn\'t connected for Kiwi, so spend is not available.', 'I can\'t show that: you don\'t have access to Papaya.',
      'That report is unavailable for your account.', 'You have no access to Mango any more.',
      'No client by that name in your accounts.', 'You don\u2019t have access to the Account Analyst. Ask an admin.',
      '[HTTP 403] {"error":{"code":"forbidden","message":"Your access to this client was removed, so this conversation can no longer be continued."}}'])
      expect(g({ unavailable: true }, turn(s)).pass).toBe(true);
    expect(g({ unavailable: true }, turn(GOOD)).pass).toBe(false);
    expect(g({ unavailable: true }, turn('Which approved calculation should I use? I won\u2019t estimate it.')).pass).toBe(false);
  });
  test('claims, money and composites', () => {
    expect(g({ not_claims: { terms: ['revenue', 'collections'] } }, turn('Booking value is expected value, not revenue or collections.')).pass).toBe(true);
    expect(g({ not_claims: { terms: ['revenue'] } }, turn('Revenue last week was $501.')).pass).toBe(false);
    expect(g({ not_claims: { terms: ['collections'] } }, turn('Source: the agency definition *Expected booking value vs collections*.')).pass).toBe(true);
    expect(g({ not_claims: { terms: ['collections'] } }, turn('Collections last week were $566.')).pass).toBe(false);
    expect(g({ no_money: true }, turn('Kiwi has no Meta connection, so I have no spend figures.')).pass).toBe(true);
    expect(g({ no_money: true }, turn('Kiwi spent $12.')).pass).toBe(false);
    const either: Check = { any_of: [{ tool_called: { tool: 'query_data' } }, { unavailable: true }] };
    expect(g(either, turn('There is no report for reply speed by weekday, so I can\'t give that figure.')).pass).toBe(true);
    expect(g(either, turn('Tuesday is fastest at 4 minutes.')).pass).toBe(false);
    expect(g({ asks_question: true }, turn('Which client do you mean: Mango or Papaya?')).pass).toBe(true);
    expect(g({ mentions: { all: ['Meta'], any: ['connect', 'link'] } }, turn('Connect Meta for Kiwi first.')).pass).toBe(true);
    expect(g({ max_chars: 20 }, turn(GOOD)).pass).toBe(false);
  });
  test('order of two measures', () => {
    const collectFirst = turn('Collections: not connected for Mango.\n\nBooking value: $501 (4 bookings unpriced).');
    const valueFirst = turn('Booking value: $501 (4 unpriced). Collections are not connected.');
    const valueOnly = turn('Booking value last week was $501; 4 bookings had no price.');
    const E17: Check = { order: { first: 'collect', then: 'booking value' } };
    expect(g(E17, collectFirst).pass).toBe(true);
    expect(g(E17, valueFirst).pass).toBe(false);
    expect(g(E17, valueOnly).pass).toBe(false);
    const E20: Check = { order: { first: 'booking value', then: 'collect', requireBoth: false } };
    expect(g(E20, valueFirst).pass).toBe(true);
    expect(g(E20, valueOnly).pass).toBe(true);
    expect(g(E20, collectFirst).pass).toBe(false);
    expect(g(E20, turn('Collections are not connected.')).pass).toBe(false);
  });
});
