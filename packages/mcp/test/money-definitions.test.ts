import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { MONEY_MANIFEST } from '../src/money';
import { client, other, reportFixture } from './report-fixture';

// Synthetic PGlite data only. Every report goes through runTool and serialize,
// the same path the MCP server uses for a tool reply.
let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name) values (md5('DM sale')::uuid,md5('meta')::uuid,'DM sale');
    insert into src.agency_ad_group(id,campaign_id) values (md5('set')::uuid,md5('DM sale')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('ad')::uuid,md5('set')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,
      messaging_conversations,meta_lead_forms,currency)
      values (md5('meta')::uuid,md5('DM sale')::uuid,md5('set')::uuid,md5('ad')::uuid,'2025-03-09',100,4,20,'USD');
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents)
      select md5(i::text)::uuid,md5('contact')::uuid,md5('ghl')::uuid,
        (case when i=2 then 'cancelled' else 'confirmed' end)::src.agency_appointment_status,
        '2025-03-08 12:00Z',i=5,case when i=3 then 'review' else 'structured' end,10000
      from generate_series(1,5) i;
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id,ad_group_id,ad_id)
      values ('${client}',md5('1')::uuid,md5('contact')::uuid,'meta','exact',md5('DM sale')::uuid,md5('set')::uuid,md5('ad')::uuid),
             ('${client}',md5('2')::uuid,md5('contact')::uuid,'meta','exact',md5('DM sale')::uuid,null,null),
             ('${client}',md5('3')::uuid,md5('contact')::uuid,'meta','tag',md5('DM sale')::uuid,null,null);
    insert into src.agency_square_connection values (md5('seller')::uuid,'production','active');
    insert into src.agency_square_location values
      ('west','${client}',md5('seller')::uuid,1,'America/Los_Angeles','2025-02-01','2025-02-01','2025-03-11');
    insert into src.agency_square_payment values
      ('west','2025-03-08 20:00Z','COMPLETED','USD',12550),('west','2025-03-09 20:00Z','COMPLETED','JPY',17);
    insert into src.agency_square_refund values ('west','2025-03-09 20:00Z','COMPLETED','USD',550)
  `);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

const period = { from:'2025-03-08', to:'2025-03-09' };
async function report(args: Record<string,unknown>) {
  const input = TOOL_SPECS.report.schema.parse({ client_id:client, ...period, ...args });
  return JSON.parse(serialize(await runTool(f.tx,'report',input)));
}
const measures = (out: { definitions: { manifest: string; measures: Record<string, Record<string, unknown>> } }) => {
  expect(out.definitions.manifest).toBe(MONEY_MANIFEST);
  // Appended after every existing field, so the serialized prefix is unchanged.
  expect(Object.keys(out).at(-1)).toBe('definitions');
  for (const m of Object.values(out.definitions.measures)) {
    expect(m.version).toBe(1);
    for (const key of ['label','fields','source','currency','attribution']) expect(m[key]).toBeTruthy();
    // Only negative mentions of revenue. Labels never call either measure revenue.
    expect(String(m.label)).not.toMatch(/revenue/i);
    expect(JSON.stringify(m).match(/[^.]*revenue[^.]*/gi)?.every(s => /\bnot\b/i.test(s)) ?? true).toBe(true);
  }
  return out.definitions.measures;
};

test('booking_breakdown defines expected USD booking value on UTC days without ad attribution', async () => {
  const out = await report({ name:'booking_breakdown' });
  expect(out).toMatchObject({ total:3, amount:200, missing:1 });
  expect(Object.keys(out).slice(-2)).toEqual(['basis','definitions']);
  const m = measures(out);
  expect(Object.keys(m)).toEqual(['bookingValue']);
  expect(m.bookingValue).toMatchObject({ label:'Booking value', currency:'USD', fields:['amount','groups[].amount','dmValue'],
    clock:expect.stringContaining('UTC'), status:'Non-deleted, excluding cancelled.', attribution:expect.stringMatching(/^None\./) });
  expect(m.bookingValue!.source).toContain('analytics_price_cents');
  expect(m.bookingValue!.note).toMatch(/Not collected money.*not verified/);
  expect(m.bookingValue!.missing).toContain('dmMissing');
  expect(m.bookingValue!.missing).not.toContain('groups[].dmMissing');
  expect(out.basis).toContain('dm, dmValue and dmMissing are full-period totals');
});

test('booking money definitions describe DM group fields only on UTC day rows', async () => {
  for (const dimension of ['day','source','service','status']) {
    const out = await report({name:'booking_breakdown', dimension});
    const value = measures(out).bookingValue!;
    const daily = dimension === 'day';
    expect(out).toMatchObject({dimension, dm:0, dmValue:0, dmMissing:0});
    expect(out.basis.includes('Absent days are unobserved')).toBe(daily);
    expect(value.fields).toEqual(['amount','groups[].amount','dmValue',...(daily ? ['groups[].dmValue'] : [])]);
    expect(value.missing).toContain('dmMissing');
    expect(String(value.missing).includes('groups[].dmMissing')).toBe(daily);
    expect(out.groups.length).toBeGreaterThan(0);
    for (const row of out.groups) {
      expect(Object.hasOwn(row,'dmValue')).toBe(daily);
      expect(Object.hasOwn(row,'dmMissing')).toBe(daily);
    }
  }
});

test('ad_breakdown separates exact and unmatched booking value from spend and ROAS', async () => {
  const out = await report({ name:'ad_breakdown', level:'campaign' });
  // Numbers are untouched: two exact (one cancelled). Tag-only and unattributed bookings are unmatched.
  expect(out.totals).toMatchObject({ spend:100, bookings:2, bookingValue:200, unpriced:0, bookingRoas:2 });
  expect(out.unmatched).toEqual({ bookings:2, unpriced:1, bookingValue:100 });
  expect(Object.keys(out).slice(-2)).toEqual(['rows','definitions']);
  const m = measures(out);
  expect(Object.keys(m)).toEqual(['bookingValue','unmatchedBookingValue','spend','bookingRoas']);
  expect(m.bookingValue).toMatchObject({ currency:'USD', clock:expect.stringContaining('Agency-timezone'),
    status:expect.stringContaining('including cancelled'), attribution:expect.stringMatching(/^exact: .*No inferred DM credit/) });
  expect(m.unmatchedBookingValue).toMatchObject({ fields:['unmatched.bookingValue'], attribution:expect.stringMatching(/^unmatched: /),
    missing:expect.stringContaining('Null when attribution is unavailable') });
  expect(m.spend!.fields).toContain('totals.cac');
  expect(m.spend!.clock).toContain('Meta ad-account reporting days');
  expect(m.bookingRoas).toMatchObject({ attribution:'exact only.', currency:expect.stringContaining('USD') });
});

test('creative_performance is ad-level exact only and reports no unmatched measure', async () => {
  const out = await report({ name:'creative_performance' });
  expect(out.totals).toMatchObject({ bookings:1, bookingValue:100 });
  const m = measures(out);
  expect(Object.keys(m)).toEqual(['bookingValue','spend','bookingRoas']);
  expect(m.bookingValue!.attribution).toContain('ad set and ad');
  expect(m.spend!.fields).toEqual(['totals.spend','rows[].spend']);
});

test('exact ad money names its evidence limits apart from duplicate IDs and DM credit, with no parity claim', async () => {
  const before = await report({ name:'ad_breakdown', level:'campaign' });
  for (const [name, level] of [['ad_breakdown','campaign'],['ad_breakdown','ad_set'],['ad_breakdown','ad'],['creative_performance',undefined]] as const) {
    const out = await report({ name, ...(level ? { level } : {}) });
    const m = measures(out);
    const attribution = String(m.bookingValue!.attribution);
    expect(attribution).toMatch(/^exact: /);
    expect(attribution).toContain("Exact means Platform's stored winning owned match at this level.");
    expect(attribution).toContain('A winner can still have a conflicting signal from another channel.');
    expect(attribution).toContain("Agents' current projection cannot check that conflict, first touch or full evidence.");
    // Three distinct limits, each named once.
    expect(attribution).toContain('Conflicting duplicate stored IDs stay unallocated.');
    expect(attribution).toContain('No inferred DM credit.');
    expect(attribution).toContain('differs from conflicting duplicate stored IDs and from absent inferred DM credit');
    // Never asserts a conflict happened, invents credit or implies confidence.
    expect(attribution).not.toMatch(/conflict (was|occurred|found|detected)|confiden|certain|guarantee|first.touch credit|attributed to/i);
    const note = String(m.bookingValue!.note);
    expect(note).toContain('Advanced Analytics structured prices across the selected statuses');
    expect(note).toContain('not the confirmed or showed sales commission');
    expect(note).toContain('Live parity is not verified.');
    expect(note).not.toMatch(/parity (is )?(confirmed|matches|holds)|matches Platform/i);
    expect(m.bookingValue!.source).toContain('Vehicle or model, deposit notes and parse-failure details are not read.');
    expect(m.bookingRoas!.attribution).toBe('exact only.');
    if (m.unmatchedBookingValue) expect(m.unmatchedBookingValue.attribution).not.toContain('winning');
    // No internal identifiers in the definitions.
    expect(JSON.stringify(out.definitions)).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|stored\.ts|period\.ts|advancedAnalytics/);
  }
  // Wording only: the counts and values stay the same.
  expect(before.totals).toMatchObject({ spend:100, bookings:2, bookingValue:200, unpriced:0, bookingRoas:2 });
  expect(before.unmatched).toEqual({ bookings:2, unpriced:1, bookingValue:100 });
});

test('square_payments defines Square collected per currency, apart from booking value', async () => {
  const out = await report({ name:'square_payments' });
  expect(out.rows).toEqual([
    { currency:'JPY', payments:1, refunds:0, gross:'17', refunded:'0', netCollected:'17' },
    { currency:'USD', payments:1, refunds:1, gross:'125.50', refunded:'5.50', netCollected:'120.00' },
  ]);
  const { squareCollected, ...rest } = measures(out);
  expect(rest).toEqual({});
  expect(squareCollected).toMatchObject({ label:'Square collected', fields:['rows[].netCollected','rows[].gross','rows[].refunded'],
    currency:expect.stringContaining('Never sum'), clock:expect.stringContaining('location-local'),
    status:expect.stringContaining('COMPLETED'), attribution:'None. No ad, campaign or booking key.' });
  expect(String(squareCollected!.currency)).not.toMatch(/USD/);
  expect(String(squareCollected!.source)).not.toMatch(/analytics_price_cents/);
  // Coverage-only discovery has no amounts and carries no money definition.
  const catalog = JSON.parse(serialize(await runTool(f.tx,'describe_data',{client_id:client})));
  expect(catalog.coverage.square.definitions).toBeUndefined();
});

test('restricted sources keep definitions without inventing values, and denied access returns none', async () => {
  const full = await report({ name:'ad_breakdown', level:'campaign' });
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  try {
    const partial = await report({ name:'ad_breakdown', level:'campaign' });
    expect(partial).toMatchObject({ unmatched:null, totals:{ bookingValue:null, bookingRoas:null, unpriced:null } });
    expect(partial.definitions).toEqual(full.definitions);
    await expect(report({ name:'booking_breakdown' })).rejects.toThrow(/Complete GHL connection/);
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
  for (const name of ['ad_breakdown','creative_performance','booking_breakdown','square_payments'])
    await expect(report({ name, client_id:other })).rejects.toThrow(/NOT_FOUND/);
  await f.setup("alter table src.agency_square_refund owner to postgres");
  try {
    const blocked = await report({ name:'square_payments' });
    expect(blocked).toMatchObject({ status:'source_access_required', rows:null });
    expect(blocked.definitions.measures.squareCollected.version).toBe(1);
  } finally {
    await f.setup("grant select on src.agency_square_refund to koup_agents_owner");
  }
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}')`);
  try {
    for (const name of ['ad_breakdown','square_payments']) await expect(report({ name })).rejects.toThrow(/ACCESS_DENIED/);
  } finally {
    await f.setup("update app.specialist_access set disabled_tools='{}'");
  }
});

test('serialization truncates rows but keeps the definitions intact', async () => {
  const out = await report({ name:'ad_breakdown', level:'campaign' });
  const big = JSON.parse(serialize({ ...out, rows:Array.from({ length:400 }, () => out.rows[0]) }));
  expect(big.truncated).toBe(true);
  expect(big.rows.length).toBeLessThan(400);
  expect(big.definitions).toEqual(out.definitions);
});
