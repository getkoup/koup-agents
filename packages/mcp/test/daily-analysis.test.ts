import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TOOL_SPECS, type ToolName } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

// First acceptance scenario (docs/product-board/program.md), synthetic Mango only.
//   1. "How did Mango do yesterday, why did bookings change, and what should I do today?"
//   2. "Which campaigns?"
// The Analyst holds report and describe_data with query_data disabled. Every step goes through
// the real TOOL_SPECS, runTool and serialize on the in-memory PGlite report fixture.
// This only shows the report evidence an answer could cite. It does not exercise a model,
// narration or live data.
//
// "Yesterday" is pinned to 2025-03-08 and compared with 2025-03-07. Dates stay explicit
// because the tools resolve an omitted date from the real clock. Before the 2025-03-09 DST
// change the three clocks are:
//   client  America/Denver   (UTC-7)  booking_counts       2025-03-08 = [03-08 07:00Z, 03-09 07:00Z)
//   UTC                                booking_breakdown, client_summary  [03-08 00:00Z, 03-09 00:00Z)
//   agency  America/New_York (UTC-5)  ad_breakdown          2025-03-08 = [03-08 05:00Z, 03-09 05:00Z)
// Expected values are derived by hand from this ledger, not read back from the code.
//
//   key            created (UTC)        status      deleted cents  label      Meta match
const ledger: [string,string,string,boolean,number|null,string,string|null][] = [
  ['prior-dm',     '2025-03-07 15:00Z', 'confirmed', false, 5000, 'DM',      'exact:C/S/A'],
  ['prior-web',    '2025-03-07 18:00Z', 'confirmed', false, 4000, 'Website', null],
  ['prior-show',   '2025-03-07 20:00Z', 'showed',    false, 6000, 'DM',      'exact:C'],
  // Denver and New York evening of 03-07, already UTC 03-08.
  ['prior-late',   '2025-03-08 03:00Z', 'new',       false, 3000, 'Website', null],
  ['day-dm',       '2025-03-08 16:00Z', 'confirmed', false, 5000, 'DM',      'exact:C/S/A'],
  ['day-cancel',   '2025-03-08 17:00Z', 'cancelled', false, 7000, 'DM',      'exact:C/S/A'],
  ['day-web-cxl',  '2025-03-08 19:00Z', 'cancelled', false, 4000, 'Website', null],
  ['day-deleted',  '2025-03-08 20:00Z', 'confirmed', true,  9000, 'DM',      'exact:C/S/A'],
  // DM label with only an inferred match. It must not earn campaign credit.
  ['day-inferred', '2025-03-08 21:00Z', 'confirmed', false, 2000, 'DM',      'inferred:C/S/A'],
  // Denver and New York evening of 03-08, already UTC 03-09. Unpriced.
  ['day-late',     '2025-03-09 04:00Z', 'confirmed', false, null, '',        null],
];
const yesterday = '2025-03-08', prior = '2025-03-07';
// Meta account days: campaign C (ad A) and campaign D (ad A2).
const spend: [string,string,string,string,string,number,number][] = [
  ['C','S','A',  prior,     'm1', 40, 4],
  ['C','S','A',  yesterday, 'm2', 60, 3],
  ['D','S2','A2',yesterday, 'm3', 15, 1],
];
const allStatuses = ['new','confirmed','showed','cancelled','noshow','invalid'];
const nonCancelled = allStatuses.filter(s => s !== 'cancelled');

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  const appts = ledger.map(([key,created,status,deleted,cents,label]) =>
    `(md5('${key}')::uuid,md5('contact-${key}')::uuid,'${status}','${created}'::timestamptz,${deleted},${cents ?? 'null'},'${label}')`);
  const matches = ledger.filter(r => r[6]).map(([key,,,,,,match]) => {
    const [level,path] = match!.split(':') as [string,string];
    const [c,s,a] = path.split('/');
    return `('${client}',md5('contact-${key}')::uuid,md5('${key}')::uuid,'meta','${level}',md5('${c}')::uuid,
      ${s ? `md5('${s}')::uuid` : 'null'},${a ? `md5('${a}')::uuid` : 'null'})`;
  });
  await f.setup(`
    update app.client_roster set name='Mango' where client_id='${client}';
    update app.client_roster set name='Other wash' where client_id='${other}';
    update src.agency_integration_mapping set timezone='America/Denver' where id=md5('ghl')::uuid;
    insert into src.agency_client_settings(client_id,daily_booking_goal) values ('${client}',5);
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}');
    insert into src.agency_campaign(id,source_account_id,name) values
      (md5('C')::uuid,md5('meta')::uuid,'Mango prospecting'),(md5('D')::uuid,md5('meta')::uuid,'Mango retargeting'),
      (md5('F')::uuid,md5('other')::uuid,'Foreign campaign');
    insert into src.agency_ad_group(id,campaign_id) values (md5('S')::uuid,md5('C')::uuid),(md5('S2')::uuid,md5('D')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('A')::uuid,md5('S')::uuid),(md5('A2')::uuid,md5('S2')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency) values
      ${spend.map(([c,s,a,date,,usd,leads]) => `(md5('meta')::uuid,md5('${c}')::uuid,md5('${s}')::uuid,md5('${a}')::uuid,'${date}',${usd},${leads},'USD')`).join(',\n')},
      (md5('other')::uuid,md5('F')::uuid,null,null,'${yesterday}',999,99,'USD');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,contact_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents,analytics_lead_source)
      select id,md5('ghl')::uuid,contact,status::src.agency_appointment_status,created,deleted,'structured',price,label
      from (values ${appts.join(',\n')}) v(id,contact,status,created,deleted,price,label);
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('foreign-ghl')::uuid,'${other}','ghl');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted,analytics_price_cents,analytics_lead_source)
      values (md5('foreign-booking')::uuid,md5('foreign-ghl')::uuid,'confirmed','${yesterday} 16:00Z',false,8800,'DM');
    insert into src.agency_analytics_attribution(client_id,contact_id,appointment_id,source,match_level,campaign_id,ad_group_id,ad_id)
      values ${matches.join(',\n')}`);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

// Every response is checked as the agent would receive it: bounded, untruncated and Mango only.
async function call(name: ToolName, args: Record<string,unknown>) {
  const text = serialize(await runTool(f.tx, name, TOOL_SPECS[name].schema.parse(args) as Record<string,unknown>));
  expect(text.length).toBeLessThanOrEqual(20_000);
  expect(text).not.toContain('"truncated"');
  expect(text).not.toContain(other);
  expect(text).not.toMatch(/Other wash|Foreign campaign|foreign-booking/);
  return JSON.parse(text);
}
const discover = () => call('describe_data', {client_id:client});
const report = (name: string, args: Record<string,unknown> = {}) => call('report', {client_id:client, name, ...args});
const day = (date: string) => ({from:date, to:date});
const campaigns = (statuses = allStatuses, extra: Record<string,unknown> = {}) =>
  report('ad_breakdown', {...day(yesterday), level:'campaign', statuses, ...extra});

test('step 1 discovery: report-only Mango offers standard reports, no flexible query and no Square collections', async () => {
  const catalog = await discover();
  expect(catalog.access).toEqual({report:true, query:false, uploads:false});
  expect(catalog.views).toEqual([]);
  expect(catalog).not.toHaveProperty('queryGuide');
  expect(catalog.scope).toMatch(/Recheck access for every follow-up/);
  for (const name of ['booking_counts','booking_breakdown','client_summary','ad_breakdown'])
    expect(catalog.reports[name]).toEqual(expect.any(String));
  // record_list needs query access. Square has no assigned location, so it is not offered.
  expect(catalog.reports.record_list).toBeUndefined();
  expect(catalog.reports.square_payments).toBeUndefined();
  expect(catalog.coverage).toMatchObject({
    client_id:client, clientTimezone:'America/Denver', timezone:'America/New_York', data_as_of:'2025-03-09',
    periodChecked:false, ghlSync:'unverified', ghlComplete:true, attributionAvailable:true, visibleMetaAccounts:1,
    square:{status:'unassigned', warning:expect.stringMatching(/No production Square location/)},
  });
  // clientYesterday follows the real clock, so the scenario pins its dates explicitly instead.
  expect(catalog.coverage.clientYesterday).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(catalog.reportGuide).toMatch(/Never silently substitute/);
  await expect(call('describe_data', {client_id:client, view:'appointments'})).rejects.toThrow(/Query access/);
  await expect(runTool(f.tx,'query_data',{view:'appointments'})).rejects.toThrow(/ACCESS_DENIED/);
  await expect(report('record_list', {...day(yesterday),entity:'contact'})).rejects.toThrow(/ACCESS_DENIED/);
});

test('step 1 bookings: yesterday on the Mango clock against the previous day, cancellations explain the drop', async () => {
  const r = await report('booking_counts', {...day(yesterday), timezone:'America/Denver', compare:'previous_period'});
  expect(r).toMatchObject({from:yesterday, to:yesterday, timezone:'America/Denver', compare:{from:prior, to:prior},
    client:'Mango', coverage:{status:'unverified', connectionsComplete:true}});
  // 03-07 Denver: prior-dm, prior-web, prior-show and prior-late (20:00 MST).
  // 03-08 Denver: day-dm, day-cancel, day-web-cxl, day-inferred and day-late (21:00 MST). day-deleted is separate.
  expect(r.baseline.totals).toEqual({created:4, cancelled:0, remaining:4, deleted:0});
  expect(r.totals).toEqual({created:5, cancelled:2, remaining:3, deleted:1});
  expect(r.rows).toEqual([{date:yesterday, created:5, cancelled:2, remaining:3, deleted:1}]);
  expect(r.changes).toEqual({
    created:{delta:1, percent:25, currentUnknownDays:0, baselineUnknownDays:0},
    cancelled:{delta:2, percent:null, currentUnknownDays:0, baselineUnknownDays:0},
    remaining:{delta:-1, percent:-25, currentUnknownDays:0, baselineUnknownDays:0},
    deleted:{delta:1, percent:null, currentUnknownDays:0, baselineUnknownDays:0},
  });
  expect(r.basis).toMatch(/Cancelled is the current status/);
  expect(r.warning).toMatch(/Null means unknown, never zero/);
  expect(r.comparisonBasis).toMatch(/Percent is unavailable for a zero baseline/);
});

test('step 1 boundaries: the same ledger on UTC days gives a different change, and cancellations leave other reports', async () => {
  // UTC 03-07 loses prior-late to 03-08, and day-late moves to 03-09.
  const utc = await report('booking_counts', {...day(yesterday), timezone:'UTC', compare:'previous_period'});
  expect(utc.baseline.totals).toEqual({created:3, cancelled:0, remaining:3, deleted:0});
  expect(utc.totals).toEqual({created:5, cancelled:2, remaining:3, deleted:1});
  expect(utc.changes.created).toMatchObject({delta:2});
  expect(utc.changes.remaining).toMatchObject({delta:0, percent:0});
  // Agency New York day matches Denver here: both evenings stay before local midnight.
  const agency = await report('booking_counts', {...day(yesterday), timezone:'America/New_York'});
  expect(agency.totals).toEqual({created:5, cancelled:2, remaining:3, deleted:1});
  // Operational UTC breakdown drops cancelled and deleted bookings and keeps unpriced rows visible.
  const byDay = await report('booking_breakdown', {from:prior, to:'2025-03-09', dimension:'day'});
  expect(byDay).toMatchObject({total:7, amount:250, missing:1, nextOffset:null});
  expect(byDay.groups.map((g: {key:string; count:number; amount:number; missing:number}) =>
    ({key:g.key, count:g.count, amount:g.amount, missing:g.missing}))).toEqual([
    {key:prior,       count:3, amount:150, missing:0},  // prior-dm, prior-web, prior-show
    {key:yesterday,   count:3, amount:100, missing:0},  // prior-late, day-dm, day-inferred
    {key:'2025-03-09',count:1, amount:0,   missing:1},  // day-late, unpriced, not zero-valued
  ]);
  expect(byDay.basis).toMatch(/excluding cancelled/);
});

test('step 1 summary: UTC goal, spend and leads for yesterday with the previous day, values are expected not collected', async () => {
  const summary = await report('client_summary', day(yesterday));
  // Non-cancelled UTC bookings: prior-late, day-dm, day-inferred. Previous UTC day: three.
  expect(summary).toMatchObject({client:{name:'Mango'}, from:yesterday, to:yesterday, currency:'USD',
    bookings:{actual:3, goal:5}, spend:75, leads:4, prev:{bookings:3, spend:40, leads:4}});
  expect(summary.sources).toMatchObject({metaComplete:true, ghlComplete:true, attributionAvailable:true});
  // Missing Square coverage does not alter any booking or delivery figure.
  const square = await report('square_payments', day(yesterday));
  expect(square).toMatchObject({status:'unassigned', rows:null, warning:expect.stringMatching(/No production Square/)});
  expect(square.basis).toMatch(/Never assume zero/);
  expect(await report('client_summary', day(yesterday))).toEqual(summary);
  expect((await report('booking_counts', {...day(yesterday), timezone:'America/Denver'})).totals)
    .toEqual({created:5, cancelled:2, remaining:3, deleted:1});
});

test('step 2 "Which campaigns?": same client and date, rechecked grants, exact matches and visible unmatched bookings', async () => {
  // The follow-up rechecks access before reading fresh evidence.
  expect((await discover()).access).toEqual({report:true, query:false, uploads:false});
  // Agency New York 03-08 selects day-dm, day-cancel, day-web-cxl, day-inferred and day-late. prior-late is 03-07 22:00.
  const all = await campaigns();
  expect(all).toMatchObject({level:'campaign', from:yesterday, to:yesterday, timezone:'America/New_York',
    currency:'USD', bookingCurrency:'USD', totalRows:2, nextOffset:null});
  expect([...all.statuses].sort()).toEqual([...allStatuses].sort());
  expect(all.rows.map((r: Record<string,unknown>) => ({name:r.name, spend:r.spend, leads:r.leads, bookings:r.bookings,
    unpriced:r.unpriced, bookingValue:r.bookingValue, bookingRoas:r.bookingRoas}))).toEqual([
    // day-dm and day-cancel are exact. day-deleted is excluded and day-inferred earns nothing.
    {name:'Mango prospecting', spend:60, leads:3, bookings:2, unpriced:0, bookingValue:120, bookingRoas:2},
    {name:'Mango retargeting', spend:15, leads:1, bookings:0, unpriced:0, bookingValue:0,   bookingRoas:0},
  ]);
  expect(all.totals).toMatchObject({spend:75, leads:4, bookings:2, bookingValue:120});
  expect(all.unmatched).toEqual({bookings:3, unpriced:1, bookingValue:60});  // day-web-cxl, day-inferred, day-late
  expect(all.basis).toMatch(/No inferred DM credit/);
  expect(all.basis).toMatch(/expected value only/);
  // Excluding cancellations changes the campaign credit as well as the totals.
  const kept = await campaigns(nonCancelled);
  expect(kept.rows[0]).toMatchObject({name:'Mango prospecting', bookings:1, bookingValue:50});
  expect(kept.unmatched).toEqual({bookings:2, unpriced:1, bookingValue:20});
  // Paging stays bounded and totals cover every page.
  const first = await campaigns(allStatuses, {limit:1});
  expect(first).toMatchObject({totalRows:2, nextOffset:1, totals:all.totals, unmatched:all.unmatched});
  expect(first.rows).toHaveLength(1);
  const second = await campaigns(allStatuses, {limit:1, offset:1});
  expect(second).toMatchObject({nextOffset:null, totals:all.totals});
  expect([...first.rows, ...second.rows]).toEqual(all.rows);
  // A revision must repeat dates, statuses and level, so filters are never silently restored.
  await expect(report('ad_breakdown', {update_of:1, level:'campaign'})).rejects.toThrow(/Repeat from, to, statuses/);
});

test('a different client is refused, and revocation fails closed for the follow-up', async () => {
  await expect(call('describe_data', {client_id:other})).rejects.toThrow(/NOT_FOUND/);
  await expect(call('report', {client_id:other, name:'ad_breakdown', ...day(yesterday), level:'campaign'})).rejects.toThrow(/NOT_FOUND/);
  await expect(call('report', {client_id:other, name:'booking_counts', ...day(yesterday)})).rejects.toThrow(/NOT_FOUND/);
  // Report revoked: discovery offers nothing and the follow-up report is denied.
  await f.setup(`update app.specialist_access set disabled_tools='{query_data,report}'`);
  expect(await discover()).toEqual({access:{report:false, query:false, uploads:false}, reports:{}, views:[], sources:{}});
  await expect(campaigns()).rejects.toThrow(/ACCESS_DENIED/);
  await expect(report('booking_counts', day(yesterday))).rejects.toThrow(/ACCESS_DENIED/);
  // Restored report access, then client access removed.
  await f.setup(`update app.specialist_access set disabled_tools='{query_data}';
    delete from app.user_client_access where user_id=md5('user')::uuid and client_id='${client}'`);
  await expect(campaigns()).rejects.toThrow(/NOT_FOUND/);
  await expect(discover()).rejects.toThrow(/NOT_FOUND/);
  // Access back, then the run token revoked.
  await f.setup(`insert into app.user_client_access(user_id,client_id) values (md5('user')::uuid,'${client}');
    update app.run_token set revoked_at=now()`);
  await expect(campaigns()).rejects.toThrow(/TOKEN_INVALID/);
  await expect(discover()).rejects.toThrow(/TOKEN_INVALID/);
});
