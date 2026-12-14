import { afterAll, beforeAll, expect, test } from 'bun:test';
import { TOOL_SPECS, type ToolName } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

// performance_review through the real TOOL_SPECS, runTool and serialize on the in-memory
// PGlite report fixture. Synthetic Mango only, no live data. Expected values are derived
// by hand from the ledgers below, not read back from the code.
//
// Mango's GHL clock is America/Denver (UTC-7 before 2025-03-09). The agency clock is
// America/New_York. Meta uses ad account days. Sales follow-up uses UTC contact days.
//
//   key            created (UTC)        status      deleted
const ledger: [string,string,string,boolean][] = [
  ['prior-dm',     '2025-03-07 15:00Z', 'confirmed', false],
  ['prior-web',    '2025-03-07 18:00Z', 'confirmed', false],
  ['prior-show',   '2025-03-07 20:00Z', 'showed',    false],
  ['prior-late',   '2025-03-08 03:00Z', 'new',       false],  // Denver 03-07 20:00
  ['day-dm',       '2025-03-08 16:00Z', 'confirmed', false],
  ['day-cancel',   '2025-03-08 17:00Z', 'cancelled', false],
  ['day-web-cxl',  '2025-03-08 19:00Z', 'cancelled', false],
  ['day-deleted',  '2025-03-08 20:00Z', 'confirmed', true],
  ['day-inferred', '2025-03-08 21:00Z', 'confirmed', false],
  ['day-late',     '2025-03-09 04:00Z', 'confirmed', false],  // Denver 03-08 21:00
  // An all-cancelled Denver day: an observed zero remaining.
  ['cxl-only',     '2025-03-03 18:00Z', 'cancelled', false],
];
// Meta account days: date, spend, instant form leads, currency.
const spend: [string,number,number][] = [
  ['2025-03-01', 10, 1], ['2025-03-02', 12, 1], ['2025-03-07', 40, 4], ['2025-03-08', 75, 4],
];
// GHL contacts by UTC creation and their outbound follow-up.
const contacts: [string,string][] = [
  ['p-auto','2025-03-07 10:00Z'], ['p-rep','2025-03-07 12:00Z'],
  ['d-silent','2025-03-08 09:00Z'], ['d-rep','2025-03-08 15:00Z'], ['d-auto','2025-03-08 18:00Z'],
];
//   contact, source, sender, sent (UTC)
const messages: [string,string,string|null,string][] = [
  ['p-auto','workflow',null,   '2025-03-07 10:01Z'],
  ['p-rep', 'app',     'u-rep','2025-03-07 12:30Z'],
  ['d-rep', 'app',     'u-rep','2025-03-08 15:03Z'],
  ['d-auto','workflow',null,   '2025-03-08 18:02Z'],
];
const yesterday = '2025-03-08', prior = '2025-03-07';
const secret = ['p-auto','p-rep','d-silent','d-rep','d-auto','u-rep','secret body','Other wash','Foreign'];

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    update app.client_roster set name='Mango' where client_id='${client}';
    update app.client_roster set name='Other wash' where client_id='${other}';
    update src.agency_integration_mapping set timezone='America/Denver' where id=md5('ghl')::uuid;
    insert into src.agency_campaign(id,source_account_id,name) values
      (md5('C')::uuid,md5('meta')::uuid,'Mango prospecting'),(md5('F')::uuid,md5('other')::uuid,'Foreign campaign');
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,date,spend,meta_lead_forms,currency) values
      ${spend.map(([date,usd,leads]) => `(md5('meta')::uuid,md5('C')::uuid,'${date}',${usd},${leads},'USD')`).join(',')},
      (md5('other')::uuid,md5('F')::uuid,'${yesterday}',999,99,'USD');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted)
      select md5(k)::uuid,md5('ghl')::uuid,s::src.agency_appointment_status,c::timestamptz,d
      from (values ${ledger.map(([k,c,s,d]) => `('${k}','${c}','${s}',${d})`).join(',')}) v(k,c,s,d);
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('foreign-ghl')::uuid,'${other}','ghl');
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted)
      values (md5('foreign-booking')::uuid,md5('foreign-ghl')::uuid,'confirmed','${yesterday} 16:00Z',false);
    insert into src.agency_ghl_contact(id,integration_mapping_id,external_id,source,provider_created_at)
      select md5(e)::uuid,md5('ghl')::uuid,e,'form',t::timestamptz
      from (values ${contacts.map(([e,t]) => `('${e}','${t}')`).join(',')}) v(e,t);
    insert into src.agency_ghl_analytics_message(id,client_id,integration_mapping_id,contact_external_id,conversation_external_id,
        direction,message_type,source,external_user_id,date_added,status,body)
      select gen_random_uuid(),'${client}',md5('ghl')::uuid,e,'conv-'||e,'outbound','TYPE_SMS',s,u,t::timestamptz,'delivered','secret body'
      from (values ${messages.map(([e,s,u,t]) => `('${e}','${s}',${u === null ? 'null' : `'${u}'`},'${t}')`).join(',')}) v(e,s,u,t)`);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

// Each response is checked as the agent receives it: bounded, untruncated and Mango only.
async function call(name: ToolName, args: Record<string,unknown>) {
  const text = serialize(await runTool(f.tx, name, TOOL_SPECS[name].schema.parse(args) as Record<string,unknown>));
  expect(text.length).toBeLessThanOrEqual(20_000);
  expect(text).not.toContain('"truncated"');
  expect(text).not.toContain(other);
  expect(text).not.toContain(client);
  expect(text).not.toMatch(/[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-/);
  for (const s of secret) expect(text).not.toContain(s);
  return JSON.parse(text);
}
const review = (args: Record<string,unknown> = {}) => call('report', {name:'performance_review', client_id:client, ...args});
const day = (date: string) => ({from:date, to:date});
const localYesterday = (zone: string) => {
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:zone}).format(new Date());
  return new Date(Date.parse(today) - 86_400_000).toISOString().slice(0,10);
};

test('yesterday on the Mango clock: leading keys, three labelled sections and the previous day', async () => {
  const r = await review({...day(yesterday), timezone:'America/Denver'});
  expect(Object.keys(r).slice(0,5)).toEqual(['from','to','timezone','compare','timezoneSource']);
  expect(Object.keys(r.compare)).toEqual(['from','to']);
  expect(Object.keys(r)).toEqual(['from','to','timezone','compare','timezoneSource','bookings','meta','sales','basis','coverage','warning']);
  expect(r).toMatchObject({from:yesterday, to:yesterday, timezone:'America/Denver', compare:{from:prior, to:prior}, timezoneSource:'requested'});
  // Denver 03-08: day-dm, day-cancel, day-web-cxl, day-inferred, day-late. day-deleted separate.
  expect(r.bookings).toMatchObject({available:true, unknownDays:0,
    totals:{created:5, cancelled:2, remaining:3, deleted:1}, baseline:{totals:{created:4, cancelled:0, remaining:4, deleted:0}},
    coverage:{source:'GHL', status:'unverified', lastSyncAt:null, copyAsOf:null}});
  // Same shape as booking_counts with compare.
  const counts = await call('report', {name:'booking_counts', client_id:client, ...day(yesterday), timezone:'America/Denver', compare:'previous_period'});
  expect(r.bookings.changes).toEqual(counts.changes);
  expect(r.bookings.comparisonBasis).toBe(counts.comparisonBasis);
  expect(r.bookings.changes).toEqual({
    created:{delta:1, percent:25, currentUnknownDays:0, baselineUnknownDays:0},
    cancelled:{delta:2, percent:null, currentUnknownDays:0, baselineUnknownDays:0},
    remaining:{delta:-1, percent:-25, currentUnknownDays:0, baselineUnknownDays:0},
    deleted:{delta:1, percent:null, currentUnknownDays:0, baselineUnknownDays:0},
  });
  // Meta account days. The other client's 999 is outside scope.
  expect(r.meta).toEqual({available:true, clock:'Meta ad account days', currency:'USD',
    current:{from:yesterday, to:yesterday, spend:75, leads:4, daysWithRows:1, complete:true, sync:'synced'},
    previous:{from:prior, to:prior, spend:40, leads:4, daysWithRows:1, complete:true, sync:'synced'}});
  // UTC follow-up. 03-08: d-rep (staff, 3 min), d-auto (automation, 2 min), d-silent (none).
  expect(r.sales).toMatchObject({available:true, clock:'UTC contact creation days', cohortFinished:true, followUpWindowClosed:true,
    current:{from:yesterday, to:yesterday, leads:3, contacted:2, within_5m:2, within_1h:2, median_minutes:2.5, never_contacted:1,
      human:{contacted:1, within_5m:1, within_1h:1, median_minutes:3}},
    previous:{from:prior, to:prior, leads:2, contacted:2, within_5m:1, within_1h:2, median_minutes:15.5, never_contacted:0,
      human:{contacted:1, within_5m:0, within_1h:1, median_minutes:30}}});
  expect(r.sales.current.note).toMatch(/cannot prove delivery/);
  expect(r.coverage).toEqual({days:1, finished:true, clocks:{bookings:'America/Denver', meta:'account day', sales:'UTC'},
    sources:{bookings:'unverified', meta:'synced', sales:'unverified'}});
  expect(r.basis).toMatch(/cannot establish its cause/);
  expect(r.basis).toMatch(/ad account days/);
  expect(r.basis).toMatch(/UTC creation day/);
  expect(r.warning).toMatch(/Null means unknown, never zero/);
  expect(r.warning).not.toMatch(/fallback|unfinished/);
  // No canned advice or attributed cause.
  expect(JSON.stringify(r)).not.toMatch(/because|you should|recommend/i);
});

test('the client clock is the default, one bound selects that day and omitted dates mean yesterday', async () => {
  const client_clock = await review(day(yesterday));
  expect(client_clock).toMatchObject({timezone:'America/Denver', timezoneSource:'client'});
  expect(await review({from:yesterday})).toMatchObject({from:yesterday, to:yesterday, compare:{from:prior, to:prior}});
  expect(await review({to:yesterday})).toMatchObject({from:yesterday, to:yesterday, compare:{from:prior, to:prior}});
  const before = localYesterday('America/Denver');
  const r = await review();
  expect([before, localYesterday('America/Denver')]).toContain(r.from);
  expect(r).toMatchObject({to:r.from, timezone:'America/Denver', timezoneSource:'client', coverage:{days:1, finished:true}});
  // No silent global data_as_of (2025-03-09 in the fixture).
  expect(r.from).not.toBe('2025-03-09');
});

test('seven days with an all-cancelled day, a missing day and observed Meta zeros', async () => {
  const r = await review({from:'2025-03-02', to:yesterday, timezone:'America/Denver'});
  expect(r).toMatchObject({from:'2025-03-02', to:yesterday, compare:{from:'2025-02-23', to:'2025-03-01'}, coverage:{days:7}});
  // Current: cxl-only on 03-03 plus 03-07 and 03-08. Baseline has no creations: unknown, never zero.
  expect(r.bookings.totals).toEqual({created:10, cancelled:3, remaining:7, deleted:1});
  expect(r.bookings.unknownDays).toBe(4);
  expect(r.bookings.baseline.totals).toEqual({created:null, cancelled:null, remaining:null, deleted:null});
  expect(r.bookings.changes.created).toEqual({delta:null, percent:null, currentUnknownDays:4, baselineUnknownDays:7});
  // Complete, synced Meta: empty account days are observed zero. Rows are counted separately.
  expect(r.meta.current).toMatchObject({spend:127, leads:9, daysWithRows:3, complete:true});
  expect(r.meta.previous).toMatchObject({from:'2025-02-23', to:'2025-03-01', spend:10, leads:1, daysWithRows:1, complete:true});
  expect(r.sales.current).toMatchObject({leads:5, contacted:4, human:{contacted:2}});
  expect(r.sales.previous).toMatchObject({leads:0, contacted:0, median_minutes:null});
  expect(r.sales.previous.note).toMatch(/No eligible contacts/);
});

test('day, size and argument limits', async () => {
  await expect(review({from:'2025-03-01', to:yesterday})).rejects.toThrow(/1 to 7 calendar days/);
  await expect(review({from:yesterday, to:prior})).rejects.toThrow(/must not be before/);
  await expect(review({from:'2025-02-30'})).rejects.toThrow();
  await expect(review({...day(yesterday), timezone:'Mars/Olympus'})).rejects.toThrow();
  // The contract accepts client_id, from, to and timezone only.
  for (const extra of [{compare:'previous_period'}, {limit:5}, {statuses:['new']}, {dimension:'day'}])
    expect(TOOL_SPECS.report.schema.safeParse({name:'performance_review', client_id:client, ...extra}).success).toBe(false);
  await expect(runTool(f.tx,'report',{name:'performance_review', client_id:client, compare:'previous_period'})).rejects.toThrow(/accepts client_id, optional from, to and an IANA timezone only/);
  await expect(runTool(f.tx,'report',{name:'performance_review', client_id:client, limit:5})).rejects.toThrow(/IANA timezone only/);
  // Other reports accept a timezone and ignore it (eval E04); the result says which clock they use instead.
  expect(TOOL_SPECS.report.schema.safeParse({name:'client_summary', client_id:client, timezone:'UTC'}).success).toBe(true);
  expect(TOOL_SPECS.report.schema.safeParse({name:'client_summary', client_id:client, timezone:'Mars/Olympus'}).success).toBe(false);
  // Seven full days fit untruncated.
  const week = await review({from:'2025-03-02', to:yesterday});
  expect(serialize(week).length).toBeLessThan(8_000);
});

test('an unfinished current day withholds changes and flags open follow-up', async () => {
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Denver'}).format(new Date());
  const r = await review(day(today));
  expect(r.coverage.finished).toBe(false);
  expect(r.bookings.changes).toBeNull();
  expect(r.bookings.comparisonBasis).toMatch(/unfinished or future/);
  expect(r.bookings.totals.created).toBeNull();
  // Meta cannot cover today, so zero is not observed.
  expect(r.meta.current).toMatchObject({spend:null, leads:null, complete:false, sync:'behind'});
  expect(r.sales.followUpWindowClosed).toBe(false);
  expect(r.warning).toMatch(/unfinished or future local day/);
  expect(r.warning).toMatch(/follow-up window is still open/);
});

test('mixed Meta currencies withhold spend but keep leads', async () => {
  await f.setup(`update src.agency_ad_performance_daily set currency='CAD' where date='${prior}' and source_account_id=md5('meta')::uuid`);
  try {
    const r = await review(day(yesterday));
    expect(r.meta).toMatchObject({available:true, currency:null,
      current:{spend:null, leads:4}, previous:{spend:null, leads:4}, warning:expect.stringMatching(/currencies/)});
    expect(r.bookings.totals.created).toBe(5);
  } finally {
    await f.setup(`update src.agency_ad_performance_daily set currency='USD'`);
  }
});

test('missing GHL keeps Meta useful on a labelled agency clock, missing Meta keeps GHL', async () => {
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  try {
    const r = await review(day(yesterday));
    expect(Object.keys(r).slice(0,5)).toEqual(['from','to','timezone','compare','timezoneSource']);
    expect(r).toMatchObject({from:yesterday, to:yesterday, timezone:'America/New_York', timezoneSource:'agency_fallback',
      compare:{from:prior, to:prior},
      bookings:{available:false, totals:null, baseline:null, changes:null},
      sales:{available:false, current:null, previous:null},
      meta:{available:true, current:{spend:75, leads:4}, previous:{spend:40, leads:4}},
      coverage:{sources:{bookings:'unavailable', meta:'synced', sales:'unavailable'}}});
    expect(r.warning).toMatch(/agency fallback America\/New_York/);
    expect(r.warning).toMatch(/Unavailable sections are not zero/);
    expect(await review({...day(yesterday), timezone:'America/Denver'})).toMatchObject({timezone:'America/Denver', timezoneSource:'requested'});
    const fallback = await review();
    expect([localYesterday('America/New_York')]).toContain(fallback.from);
    await f.setup(`update src.agency_setting set reporting_timezone='UTC' where id=1`);
    expect(await review(day(yesterday))).toMatchObject({timezone:'UTC', timezoneSource:'utc_fallback'});
    await f.setup(`update src.agency_setting set reporting_timezone='America/New_York' where id=1`);
    await f.setup("update app.source_connection set enabled=false where platform='meta'");
    const none = await review(day(yesterday));
    expect(none).toMatchObject({bookings:{available:false}, meta:{available:false, current:null, previous:null}, sales:{available:false}});
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
  await f.setup("update app.source_connection set enabled=false where platform='meta'");
  try {
    const r = await review(day(yesterday));
    expect(r).toMatchObject({timezone:'America/Denver', timezoneSource:'client',
      bookings:{available:true, totals:{created:5}}, sales:{available:true, current:{leads:3}},
      meta:{available:false, reason:expect.stringMatching(/Meta/), current:null, previous:null}});
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
});

test('a named lead subset leaves the official review and its two windows intact', async () => {
  const before = await review(day(yesterday));
  await f.setup(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params,author_id)
    values ('calc.site_leads',1,'calculation','site leads','Only when the user names "site leads"',
      '{"metric":"leads","sources":["website"]}',md5('user')::uuid)`);
  const catalog = await runTool(f.tx,'describe_data',{client_id:client});
  expect(catalog).toMatchObject({reports:{performance_review:expect.any(String),calculation:expect.any(String)},
    calculations:[{name:'site leads',source:'agency',version:1}]});
  const pin = {calculation_name:'site leads',calculation_source:'agency',calculation_version:1};
  const args = {name:'calculation',client_id:client,...day(yesterday),...pin};
  const schema = TOOL_SPECS.report.schema;
  const result = JSON.parse(serialize(await runTool(f.tx,'report',schema.parse(args))));
  expect(result).toMatchObject({status:'ready',value:0,inputs:{website:0}});
  for (const extra of [{compare:'previous_period'}, {level:'campaign'}]) {
    expect(schema.safeParse({...args,...extra}).success).toBe(false);
  }
  // A timezone is ignored, not rejected: the same figures, with a note naming the calculation's own clock.
  const zoned = JSON.parse(serialize(await runTool(f.tx,'report',schema.parse({...args,timezone:'America/Denver'}))));
  expect(zoned.clockNote).toMatch(/^timezone "America\/Denver" was not used: calculation has a fixed clock\. Its figures use the clock named in its clock field\./);
  const {clockNote: _note, ...same} = zoned;
  expect(same).toEqual(result);
  for (const name of ['performance_review','booking_counts','ad_breakdown']) {
    expect(schema.safeParse({...args,name}).success).toBe(false);
  }
  const after = await review(day(yesterday));
  expect(after.meta).toEqual(before.meta);
  expect(after.meta.current.leads).toBe(4);
  expect(after.compare).toEqual(day(prior));
});

test('discovery offers the review, and grants, scope and revocation fail closed', async () => {
  const discover = async () => JSON.parse(serialize(await runTool(f.tx,'describe_data',{client_id:client})));
  const catalog = await discover();
  expect(catalog.reports.performance_review).toMatch(/opt-in investigation/);
  // Flexible queries and discovery disabled: the report grant alone suffices.
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data,describe_data}')`);
  expect((await review(day(yesterday))).bookings.totals.created).toBe(5);
  await expect(runTool(f.tx,'query_data',{view:'appointments'})).rejects.toThrow(/ACCESS_DENIED/);
  await expect(runTool(f.tx,'describe_data',{client_id:client})).rejects.toThrow(/ACCESS_DENIED/);
  // Another client is out of scope.
  await expect(call('report', {name:'performance_review', client_id:other, ...day(yesterday)})).rejects.toThrow(/NOT_FOUND/);
  // Report revoked.
  await f.setup(`update app.specialist_access set disabled_tools='{query_data,report}'`);
  await expect(review(day(yesterday))).rejects.toThrow(/ACCESS_DENIED/);
  expect((await discover()).reports).toEqual({});
  // Client access removed.
  await f.setup(`update app.specialist_access set disabled_tools='{}';
    delete from app.user_client_access where user_id=md5('user')::uuid and client_id='${client}'`);
  await expect(review(day(yesterday))).rejects.toThrow(/NOT_FOUND/);
  // Run token revoked.
  await f.setup(`insert into app.user_client_access(user_id,client_id) values (md5('user')::uuid,'${client}');
    update app.run_token set revoked_at=now()`);
  await expect(review(day(yesterday))).rejects.toThrow(/TOKEN_INVALID/);
});
