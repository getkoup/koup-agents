import { afterAll, beforeAll, expect, test } from 'bun:test';
import type { adBreakdown } from '../src/ad-breakdown';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

// Synthetic PGlite only. Each report goes through runTool and serialize, as an MCP reply does.
// 03-01 mixed, 03-02 genuine $0, 03-03 all unpriced, 03-04 spend without bookings, 03-05 no spend.
let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const appt = (id: string, day: string, status: string, parse: string | null, cents: number | null, label: string) =>
    `(md5('${id}')::uuid,md5('c${id}')::uuid,md5('ghl')::uuid,'${status}','2025-03-0${day} 12:00Z',false,` +
    `${parse ? `'${parse}'` : 'null'},${cents ?? 'null'},'${label}')`;
  const exact = (id: string, ad: string) =>
    `('${client}',md5('${id}')::uuid,md5('c${id}')::uuid,'meta','exact',md5('camp')::uuid,md5('set')::uuid,md5('${ad}')::uuid)`;
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name) values (md5('camp')::uuid,md5('meta')::uuid,'Camp');
    insert into src.agency_ad_group(id,campaign_id) values (md5('set')::uuid,md5('camp')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('a1')::uuid,md5('set')::uuid),(md5('a2')::uuid,md5('set')::uuid),(md5('a3')::uuid,md5('set')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,messaging_conversations,meta_lead_forms,currency)
      select md5('meta')::uuid,md5('camp')::uuid,md5('set')::uuid,md5(a)::uuid,d::date,s,1,1,'USD'
      from (values ('a1',100),('a2',50),('a3',10)) x(a,s), generate_series('2025-03-01'::date,'2025-03-04','1 day') d;
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents,analytics_lead_source) values
      ${appt('m1','1','confirmed','structured',10000,'DM')}, ${appt('m2','1','confirmed','review',10000,'dm lead')},
      ${appt('m3','1','confirmed','structured',2000,'Facebook')}, ${appt('m4','1','confirmed','structured',5000,'Google')},
      ${appt('m5','1','confirmed',null,null,'Direct Message')}, ${appt('m6','1','cancelled','structured',3000,'DM')},
      ${appt('z1','2','confirmed','structured',0,'Facebook')},
      ${appt('u1','3','confirmed','review',null,'Facebook')}, ${appt('u2','3','showed','review',4000,'Facebook')},
      ${appt('free','5','confirmed','structured',5000,'DM')};
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id,ad_group_id,ad_id) values
      ${exact('m1','a1')}, ${exact('m2','a1')}, ${exact('m3','a2')}, ${exact('m6','a2')}, ${exact('z1','a1')}, ${exact('u1','a1')}, ${exact('u2','a2')},
      ${exact('free','a1')}
  `);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function report(args: Record<string, unknown>) {
  const input = TOOL_SPECS.report.schema.parse({ client_id: client, ...args });
  return JSON.parse(serialize(await runTool(f.tx, 'report', input)));
}
const day = (d: string) => ({ from: `2025-03-0${d}`, to: `2025-03-0${d}` });
const scope = (status: string, bookings: number | null, unpriced: number | null) =>
  ({ status, bookings, priced: bookings === null ? null : bookings - unpriced!, unpriced });
const ad = (d: string, extra: object = {}) => report({ name: 'ad_breakdown', level: 'campaign', ...day(d), ...extra });
const creative = (d: string, extra: object = {}) => report({ name: 'creative_performance', ...day(d), ...extra });
const bookings = (d: string, extra: object = {}) => report({ name: 'booking_breakdown', ...day(d), ...extra });

test('pricing sits before the pinned trailing keys and leaves every existing value unchanged', async () => {
  const b = await bookings('1'), a = await ad('1'), c = await creative('1');
  expect(Object.keys(b).slice(-3)).toEqual(['pricing', 'basis', 'definitions']);
  expect(Object.keys(a).slice(-3)).toEqual(['pricing', 'rows', 'definitions']);
  expect(Object.keys(c).slice(-3)).toEqual(['pricing', 'basis', 'definitions']);
  // Report-history headers still lead the serialized text.
  expect(JSON.stringify(a)).toMatch(/^\{"level":"campaign","from":"2025-03-01","to":"2025-03-01"/);
  expect(JSON.stringify(b)).toMatch(/^\{"client":"First","from":"2025-03-01","to":"2025-03-01"/);
  // Known priced subtotals and partial ROAS keep their existing values.
  expect(b).toMatchObject({ total: 5, amount: 170, missing: 2, dm: 3, dmValue: 100, dmMissing: 2 });
  expect(a.totals).toMatchObject({ spend: 160, bookings: 4, unpriced: 1, bookingValue: 150, bookingRoas: 0.9375 });
  expect(a.unmatched).toEqual({ bookings: 2, unpriced: 1, bookingValue: 50 });
  expect(c.totals).toMatchObject({ spend: 160, bookings: 4, unpriced: 1, bookingValue: 150, bookingRoas: 0.9375 });
  // No per-row additions.
  for (const row of [...a.rows, ...c.rows]) expect(Object.keys(row).filter(k => k === 'pricing' || k === 'priced')).toEqual([]);
  for (const g of b.groups) expect(Object.keys(g).sort()).toEqual(['amount', 'count', 'key', 'missing']);
});

test('mixed pricing is partial with DM as a subset and unmatched kept apart', async () => {
  const b = await bookings('1');
  expect(b.pricing).toMatchObject({ ...scope('partial', 5, 2), dm: scope('partial', 3, 2) });
  // DM is a subset of the same bookings, never added.
  expect(b.pricing.dm.bookings).toBeLessThanOrEqual(b.pricing.bookings);
  expect(b.pricing.basis).toContain('group amount is a priced subtotal');
  expect(b.pricing.basis).toMatch(/dm, a subset of the same bookings/);
  for (const name of ['ad', 'creative']) {
    const out = name === 'ad' ? await ad('1') : await creative('1');
    expect(out.pricing).toMatchObject({ ...scope('partial', 4, 1), roas: 'partial' });
    expect(out.pricing.basis).toContain('Only complete means full priced ROAS');
    expect(out.pricing.basis).toContain('unpriced means unknown ROAS');
  }
  const a = await ad('1');
  expect(a.pricing.unmatched).toEqual(scope('partial', 2, 1));
  // Exact plus unmatched covers each of the six selected bookings once.
  expect(a.pricing.bookings + a.pricing.unmatched.bookings).toBe(6);
  expect(a.pricing.basis).toContain('never added to totals');
  expect((await creative('1')).pricing.unmatched).toBeUndefined();
  // Row values are interpreted by a single rule rather than per-row fields.
  const rows = (await report({ name: 'ad_breakdown', level: 'ad', ...day('1') })).rows;
  expect(rows.map((r: { bookings: number; unpriced: number }) => [r.bookings, r.unpriced])).toEqual([[2, 1], [2, 0], [0, 0]]);
});

test('a genuine $0 price is complete, while all-unpriced 0 is unknown', async () => {
  const zero = await ad('2'), none = await ad('3');
  expect(zero.totals).toMatchObject({ bookings: 1, unpriced: 0, bookingValue: 0, bookingRoas: 0 });
  expect(zero.pricing).toMatchObject({ ...scope('complete', 1, 0), roas: 'complete', unmatched: scope('no_bookings', 0, 0) });
  expect(none.totals).toMatchObject({ bookings: 2, unpriced: 2, bookingValue: 0, bookingRoas: 0 });
  expect(none.pricing).toMatchObject({ ...scope('unpriced', 2, 2), roas: 'unpriced' });
  expect(none.pricing.basis).toContain('value 0 is unknown, not $0');
  expect((await creative('2')).pricing).toMatchObject({ ...scope('complete', 1, 0), roas: 'complete' });
  expect((await creative('3')).pricing).toMatchObject({ ...scope('unpriced', 2, 2), roas: 'unpriced' });
  expect((await bookings('2')).pricing).toMatchObject({ ...scope('complete', 1, 0), dm: scope('no_bookings', 0, 0) });
  expect((await bookings('3')).pricing).toMatchObject({ ...scope('unpriced', 2, 2), dm: scope('no_bookings', 0, 0) });
});

test('spend without bookings is no_bookings, not a priced zero', async () => {
  const a = await ad('4');
  expect(a.totals).toMatchObject({ spend: 160, bookings: 0, bookingValue: 0, bookingRoas: 0 });
  expect(a.pricing).toMatchObject({ ...scope('no_bookings', 0, 0), roas: 'no_bookings', unmatched: scope('no_bookings', 0, 0) });
  expect((await creative('4')).pricing).toMatchObject({ ...scope('no_bookings', 0, 0), roas: 'no_bookings' });
  const b = await bookings('4');
  expect(b).toMatchObject({ total: 0, amount: 0, missing: 0 });
  expect(b.pricing).toMatchObject({ ...scope('no_bookings', 0, 0), dm: scope('no_bookings', 0, 0) });
});

test('a priced booking with zero spend still has no ROAS', async () => {
  for (const out of [await ad('5'), await creative('5')]) {
    expect(out.totals).toMatchObject({ spend: 0, bookings: 1, bookingValue: 50, unpriced: 0, bookingRoas: null });
    expect(out.pricing).toMatchObject({ ...scope('complete', 1, 0), roas: null });
  }
});

test('pricing spans all pages at maximum and past-end paging and survives truncation', async () => {
  const range = { from: '2025-03-01', to: '2025-03-04' };
  const pages: Awaited<ReturnType<typeof adBreakdown>>[] = [];
  for (const offset of [0, 1, 2, 3]) pages.push(await report({ name: 'ad_breakdown', level: 'ad', ...range, limit: 1, offset }));
  pages.push(await report({ name: 'ad_breakdown', level: 'ad', ...range, limit: 50 }));
  expect(pages.map(p => p.rows.length)).toEqual([1, 1, 1, 0, 3]);
  for (const p of pages) expect(p.pricing).toEqual(pages[0].pricing);
  // Exact m1,m2,m3,m6,z1,u1,u2; unmatched m4,m5.
  expect(pages[0].pricing).toMatchObject({ ...scope('partial', 7, 3), roas: 'partial', unmatched: scope('partial', 2, 1) });
  const c = [await report({ name: 'creative_performance', ...range, limit: 25 }), await report({ name: 'creative_performance', ...range, limit: 1, offset: 5 })];
  expect(c[1].rows).toEqual([]);
  expect(c[1].pricing).toEqual(c[0].pricing);
  const b = await report({ name: 'booking_breakdown', dimension: 'day', ...range, limit: 25 });
  expect(b.groups.map((g: { key: string }) => g.key)).toEqual(['2025-03-01', '2025-03-02', '2025-03-03']);
  expect(b.pricing).toMatchObject({ ...scope('partial', 8, 4), dm: scope('partial', 3, 2) });
  expect(b.pricing.basis).toContain('Day groups apply the same rule to dmValue');
  expect((await report({ name: 'booking_breakdown', dimension: 'day', ...range, limit: 1, offset: 3 })).pricing).toEqual(b.pricing);
  const big = JSON.parse(serialize({ ...pages[4], rows: Array.from({ length: 400 }, () => pages[4].rows[0]) }));
  expect(big.truncated).toBe(true);
  expect(big.pricing).toEqual(pages[4].pricing);
  expect(JSON.stringify(big).length).toBeLessThanOrEqual(20_000);
  expect(big.nextOffset).toBe(big.rows.length);
  expect(JSON.stringify(pages[4].pricing).length).toBeLessThan(900);
  expect(JSON.stringify(b.pricing).length).toBeLessThan(800);
});

test('restricted and disconnected sources report unavailable, never a priced zero', async () => {
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  try {
    for (const out of [await ad('1'), await creative('1')]) {
      expect(out.totals).toMatchObject({ bookings: null, unpriced: null, bookingValue: null, bookingRoas: null });
      expect(out.pricing).toMatchObject({ ...scope('unavailable', null, null), roas: null });
    }
    expect((await ad('1')).pricing.unmatched).toEqual(scope('unavailable', null, null));
    await expect(bookings('1')).rejects.toThrow(/Complete GHL connection/);
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
  await f.setup("update app.source_connection set enabled=false where platform='meta'");
  try {
    const a = await ad('1'), c = await creative('1');
    expect(a).toMatchObject({ totals: null, unmatched: null });
    expect(a.pricing).toMatchObject({ ...scope('unavailable', null, null), roas: null, unmatched: scope('unavailable', null, null) });
    expect(c.totals).toMatchObject({ bookings: null, unpriced: null, bookingValue: null, bookingRoas: null });
    expect(c.pricing).toMatchObject({ ...scope('unavailable', null, null), roas: null });
    // GHL-only bookings are unaffected by the ad source.
    expect((await bookings('1')).pricing).toMatchObject(scope('partial', 5, 2));
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
});

test('revoked or out-of-scope access returns no pricing', async () => {
  for (const name of ['ad_breakdown', 'creative_performance', 'booking_breakdown'])
    await expect(report({ name, client_id: other, ...day('1') })).rejects.toThrow(/NOT_FOUND/);
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}')`);
  try {
    for (const name of ['ad_breakdown', 'creative_performance', 'booking_breakdown'])
      await expect(report({ name, ...day('1') })).rejects.toThrow(/ACCESS_DENIED/);
  } finally {
    await f.setup("update app.specialist_access set disabled_tools='{}'");
  }
  await f.setup(`delete from app.user_client_access where client_id='${client}'`);
  try {
    for (const name of ['ad_breakdown', 'creative_performance', 'booking_breakdown'])
      await expect(report({ name, ...day('1') })).rejects.toThrow(/NOT_FOUND|ACCESS_DENIED/);
  } finally {
    await f.setup(`insert into app.user_client_access values (md5('user')::uuid,'${client}')`);
  }
  expect((await ad('1')).pricing.status).toBe('partial');
});
