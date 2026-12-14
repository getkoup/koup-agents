import { afterAll, beforeAll, expect, test } from 'bun:test';
import { calculationName, parseCalculationRule } from '@koup-agents/contracts';
import { callFn } from '../src/db';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

// Synthetic PGlite data only. Every read goes through runTool and serialize,
// the path the MCP server uses, as the scoped runtime role.
let f: Awaited<ReturnType<typeof reportFixture>>;
const period = { from:'2025-03-08', to:'2025-03-09' };
const id = (key: string) => `md5('${key}')::uuid`;

beforeAll(async () => {
  f = await reportFixture();
  // Every counter carries the same number on each row. Only the shared selector
  // may decide which one counts. Rows outside Windsor or another client never count.
  await f.setup(`
    insert into src.agency_source_account(id,client_id,platform,status,data_provider,connector,last_synced_at)
      values (${id('forms')},'${client}','facebook','active','windsor','facebook_leads','2025-03-11');
    insert into src.agency_campaign(id,source_account_id,name,objective) values
      (${id('dm')},md5('meta')::uuid,'Spring DM push',null),(${id('web')},md5('meta')::uuid,'Spring offer','OUTCOME_LEADS'),
      (${id('form')},md5('meta')::uuid,'Spring offer form','OUTCOME_LEADS'),(${id('foreign')},md5('other')::uuid,'DM other',null),
      (${id('feed')},${id('forms')},'Lead feed',null);
    insert into src.agency_ad_group(id,campaign_id,destination_type) values
      (${id('dm set')},${id('dm')},'MESSENGER'),(${id('web set')},${id('web')},'WEBSITE'),(${id('form set')},${id('form')},'ON_AD');
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,date,spend,
      messaging_conversations,leads,meta_lead_forms,currency) values
      (md5('meta')::uuid,${id('dm')},${id('dm set')},'2025-03-08',30,5,5,5,'USD'),
      (md5('meta')::uuid,${id('web')},${id('web set')},'2025-03-09',20,3,3,3,'USD'),
      (md5('meta')::uuid,${id('form')},${id('form set')},'2025-03-09',10,2,2,2,'USD'),
      (md5('meta')::uuid,${id('form')},${id('form set')},'2025-03-10',99,9,9,9,'USD'),
      (md5('other')::uuid,${id('foreign')},null,'2025-03-09',500,50,50,50,'USD'),
      (${id('forms')},${id('feed')},null,'2025-03-09',700,70,70,70,'USD');
    -- Five live bookings in New York agency days: two exact owned, one other-client
    -- claim (unmatched), one deleted and one cancelled. Prices: one missing.
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents) values
      (${id('b1')},${id('c')},md5('ghl')::uuid,'confirmed','2025-03-08 15:00Z',false,'structured',10000),
      (${id('b2')},${id('c')},md5('ghl')::uuid,'showed','2025-03-09 15:00Z',false,'review',5000),
      (${id('b3')},${id('c')},md5('ghl')::uuid,'confirmed','2025-03-09 15:00Z',false,'structured',2500),
      (${id('b4')},${id('c')},md5('ghl')::uuid,'confirmed','2025-03-09 15:00Z',true,'structured',90000),
      (${id('b5')},${id('c')},md5('ghl')::uuid,'cancelled','2025-03-09 15:00Z',false,'structured',70000),
      (${id('b6')},${id('c')},md5('ghl')::uuid,'confirmed','2025-03-10 06:00Z',false,'structured',80000);
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id) values
      ('${client}',${id('b1')},${id('c')},'meta','exact',${id('dm')}),('${client}',${id('b2')},${id('c')},'meta','exact',${id('web')}),
      ('${client}',${id('b3')},${id('c')},'meta','exact',${id('foreign')}),('${client}',${id('b5')},${id('c')},'meta','exact',${id('dm')});
    insert into src.agency_square_connection values (md5('seller')::uuid,'production','active');
    insert into src.agency_square_location values
      ('west','${client}',md5('seller')::uuid,1,'America/Los_Angeles','2025-02-01','2025-02-01','2025-03-11');
    insert into src.agency_square_payment values
      ('west','2025-03-08 20:00Z','COMPLETED','USD',12550),('west','2025-03-09 20:00Z','COMPLETED','JPY',17);
    insert into src.agency_square_refund values ('west','2025-03-09 20:00Z','COMPLETED','USD',550)
  `);
}, 30_000);
afterAll(async () => { await f?.db.close(); });

async function call(name: 'report' | 'describe_data', args: Record<string, unknown>) {
  return JSON.parse(serialize(await runTool(f.tx, name, TOOL_SPECS[name].schema.parse(args))));
}
const pin = (calculation_name: string, calculation_source: string, calculation_version: number, extra = {}) =>
  call('report', { name:'calculation', client_id:client, ...period, calculation_name, calculation_source, calculation_version, ...extra });
const discovered = async () => (await call('describe_data', { client_id:client })).calculations;

// Approved calculations are business rules of kind 'calculation'. Rows are
// given as [scope, name, version, rule] histories; only each scope's latest
// revision is stored, with its version, and nothing for a null rule (an agency
// removal, or a client reset that inherits the agency revision).
const revise = (rows: [string | null, string, number, object | null][]) => {
  const heads = new Map<string, [string | null, string, number, object | null]>();
  for (const row of rows) {
    const key = `${row[0]}|${row[1]}`;
    if (!heads.has(key) || heads.get(key)![2] < row[2]) heads.set(key, row);
  }
  const values = [...heads.values()].filter(([, , , rule]) => rule !== null).map(([scope, name, version, rule]) =>
    `(app_private.calculation_rule_key('${name}'),${scope ? `'${scope}'` : 'null'},${version},'calculation','${name}',` +
    `'Only when the user names "${name}"','${JSON.stringify(rule)}'::jsonb,md5('user')::uuid)`);
  return f.setup('insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,params,author_id) values ' +
    values.join(','));
};

test('without approved history the reader lists nothing and refuses a reference', async () => {
  expect(await callFn(f.tx, 'calculation_rules', { client_id:client })).toEqual([]);
  const out = await call('describe_data', { client_id:client });
  expect(out.calculations).toBeUndefined();
  expect(out.reports.calculation).toBeUndefined();
  await expect(pin('web cpl','agency',1)).rejects.toThrow(/No approved calculation/);
});

test('one shared selector picks exactly one counter per row, even when all counters agree', async () => {
  const rows = await f.tx.unsafe(`select campaign_id::text as campaign,reported_lead_source as source,reported_leads::int as leads
    from koup_data.ad_daily where client_id=$1 and date between $2 and $3 order by date,source,leads`, [client, period.from, period.to]);
  expect(rows.map(r => [r.source, r.leads])).toEqual([['dm',5],['form',2],['form',70],['website',3]]);
  // The leads view never exposes the selector to flexible queries.
  expect(JSON.stringify((await call('describe_data', { client_id:client, view:'ad_daily' })).views)).not.toContain('reported_lead_source');
});

test('agency, client override, reset and removal resolve to one effective revision per name', async () => {
  const cpl = { metric:'cost_per_lead', sources:['website','form'] };
  await revise([
    [null,'web cpl',1,cpl], [client,'web cpl',1,{ metric:'leads', sources:['website'] }], [client,'web cpl',2,null],
    [null,'dm leads',1,{ metric:'leads', sources:['dm'] }], [client,'dm leads',1,{ metric:'leads', sources:['form'] }],
    [null,'all leads',1,{ metric:'leads', sources:['dm','website','form'] }], [other,'all leads',1,{ metric:'spend' }],
    [null,'total spend',1,{ metric:'spend' }],
    [null,'exact cpb',1,{ metric:'cost_per_booking', statuses:['confirmed','showed'] }],
    [null,'exact bookings',1,{ metric:'attributed_bookings', statuses:['confirmed','showed'] }],
    [null,'booking roas',1,{ metric:'booking_roas', statuses:['confirmed','showed'] }],
    [null,'expected value',1,{ metric:'booking_value', statuses:['confirmed','showed'] }],
    [null,'cash',1,{ metric:'collections', currency:'USD' }],
    [null,'gone',1,{ metric:'spend' }], [null,'gone',2,null],
    [null,'broken',1,{ metric:'spend' }], [client,'broken',1,{ metric:'collections', currency:'ZZZ' }],
  ]);
  const rules = await callFn(f.tx, 'calculation_rules', { client_id:client });
  for (const rule of rules) expect(Object.keys(rule).sort()).toEqual(['name','rule','source','version']);
  expect(rules.find((r: { name: string }) => r.name === 'gone')).toBeUndefined();
  expect(await discovered()).toEqual([
    { name:'all leads', source:'agency', version:1 }, { name:'booking roas', source:'agency', version:1 },
    { name:'cash', source:'agency', version:1 }, { name:'dm leads', source:'client', version:1 },
    { name:'exact bookings', source:'agency', version:1 }, { name:'exact cpb', source:'agency', version:1 },
    { name:'expected value', source:'agency', version:1 }, { name:'total spend', source:'agency', version:1 },
    { name:'web cpl', source:'agency', version:1 },
  ]);
  expect((await call('describe_data', { client_id:client })).reports.calculation).toContain('explicit request');
  // The migration rejects non-canonical labels. A three-letter currency
  // still has to pass the shared currency check when the reader resolves it.
  await expect(revise([[null,'Bad Name',1,{ metric:'spend' }]])).rejects.toThrow(/check constraint/);
  expect(calculationName('Bad Name')).not.toBe('Bad Name');
  // A malformed client override never falls back to the agency definition.
  expect(parseCalculationRule(rules.find((r: { name: string }) => r.name === 'broken').rule)).toBeNull();
  await expect(pin('broken','client',1)).rejects.toThrow(/unavailable. No fallback/);
  await expect(pin('broken','agency',1)).rejects.toThrow(/changed/);
});

test('lead calculations use all owned Windsor spend over the selected reported lead buckets', async () => {
  const cpl = await pin('web cpl','agency',1);
  expect(Object.keys(cpl).slice(0,2)).toEqual(['from','to']);
  expect(cpl).toMatchObject({ status:'ready', value:12, unit:'USD per lead', clock:'Meta account reporting days', timezone:null,
    calculation:{ name:'web cpl', source:'agency', version:1, metric:'cost_per_lead' }, filters:{ sources:['website','form'] },
    inputs:{ website:3, form:2, spend:60 }, coverage:{ metaComplete:true } });
  expect(cpl.exclusions).toEqual(['Excluded lead sources: dm.']);
  expect(cpl.formula).toBe('All Meta spend ÷ reported leads (website + form)');
  expect(await pin('dm leads','client',1)).toMatchObject({ value:2, inputs:{ form:2 } });
  expect(await pin('all leads','agency',1)).toMatchObject({ value:10, inputs:{ dm:5, website:3, form:2 } });
  await revise([[client,'local leads',1,{metric:'leads',sources:['dm','form']}]]);
  expect(await pin('local leads','client',1)).toMatchObject({
    value:7, inputs:{dm:5,form:2}, exclusions:['Excluded lead sources: website.'],
  });
  expect(await pin('total spend','agency',1)).toMatchObject({ value:60, unit:'USD' });
  const text = serialize(await runTool(f.tx,'report',TOOL_SPECS.report.schema.parse(
    { name:'calculation', client_id:client, ...period, calculation_name:'web cpl', calculation_source:'agency', calculation_version:1 })));
  expect(text.length).toBeLessThan(2000);
  expect(text).not.toMatch(/rows|author|restored|proposal|md5/);
});

test('exact bookings come from owned campaigns. Unmatched and unpriced stay apart. Value uses all selected bookings', async () => {
  const cpb = await pin('exact cpb','agency',1);
  expect(cpb).toMatchObject({ status:'ready', value:30, inputs:{ bookings:2, spend:60 }, timezone:'America/New_York',
    clock:'Meta account reporting days and GHL creation on agency days (America/New_York)', filters:{ statuses:['confirmed','showed'] } });
  expect(cpb.exclusions.join(' ')).toContain('1 unmatched bookings excluded. No inferred credit.');
  expect(await pin('exact bookings','agency',1)).toMatchObject({ status:'ready', value:2 });
  expect(await pin('booking roas','agency',1)).toMatchObject({ status:'partial', value:100/60, inputs:{ unpriced:1, bookingValueUSD:100 } });
  // b1 + b2 (unpriced) + b3 (unmatched): deleted, cancelled and next-day rows excluded.
  expect(await pin('expected value','agency',1)).toMatchObject({ status:'partial', value:125, unit:'USD',
    inputs:{ bookings:3, unpriced:1, bookingValueUSD:125 }, clock:'GHL creation on agency days (America/New_York)' });
});

test('collections read only the covered Square currency as an exact decimal', async () => {
  const cash = await pin('cash','agency',1);
  expect(cash).toMatchObject({ status:'ready', value:'120.00', unit:'USD', inputs:{ gross:'125.50', refunded:'5.50' },
    coverage:{ square:{ status:'covered' } } });
});

test('pins are exact. Stale, mismatched, foreign or freeform references are refused without fallback', async () => {
  await expect(pin('dm leads','agency',1)).rejects.toThrow(/changed/);
  await expect(pin('web cpl','agency',2)).rejects.toThrow(/changed/);
  await expect(pin('Web CPL','agency',1)).rejects.toThrow(/canonical/);
  await expect(pin('gone','agency',1)).rejects.toThrow(/No approved calculation/);
  await expect(pin('web cpl','agency',1,{ level:'campaign' })).rejects.toThrow(/only/);
  expect(() => TOOL_SPECS.report.schema.parse({ name:'calculation', client_id:client, ...period,
    calculation_name:'web cpl', calculation_source:'agency', calculation_version:1, rule:{ metric:'spend' } })).toThrow();
  await expect(call('report', { name:'calculation', client_id:client, to:period.to,
    calculation_name:'web cpl', calculation_source:'agency', calculation_version:1 })).rejects.toThrow(/explicit from and to/);
  await expect(call('report', { name:'ad_breakdown', client_id:client, ...period, calculation_name:'web cpl' })).rejects.toThrow(/Only the calculation report/);
  await expect(callFn(f.tx, 'calculation_rules', { client_id:client, name:'web cpl' })).rejects.toThrow(/client_id only/);
  // Another client's override and the client outside this run's scope stay hidden.
  await expect(pin('all leads','client',1)).rejects.toThrow(/changed/);
  await expect(callFn(f.tx, 'calculation_rules', { client_id:other })).rejects.toThrow(/NOT_FOUND/);
  await expect(call('report', { name:'calculation', client_id:other, ...period,
    calculation_name:'all leads', calculation_source:'client', calculation_version:1 })).rejects.toThrow(/NOT_FOUND/);
  // A newer approved head invalidates the old pin. The old result is not relabelled.
  await revise([[null,'total spend',2,{ metric:'leads', sources:['dm'] }]]);
  await expect(pin('total spend','agency',1)).rejects.toThrow(/changed/);
  expect(await pin('total spend','agency',2)).toMatchObject({ value:5, calculation:{ version:2, metric:'leads' } });
});

test('report access gates discovery and every read, including after revocation', async () => {
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}')`);
  try {
    await expect(callFn(f.tx, 'calculation_rules', { client_id:client })).rejects.toThrow(/ACCESS_DENIED/);
    await expect(pin('web cpl','agency',1)).rejects.toThrow(/ACCESS_DENIED/);
    const out = await call('describe_data', { client_id:client });
    expect(out.calculations).toBeUndefined();
    expect(out.reports).toEqual({});
  } finally {
    await f.setup("update app.specialist_access set disabled_tools='{}'");
  }
  await f.setup(`delete from app.user_client_access where client_id='${client}'`);
  try {
    await expect(pin('web cpl','agency',1)).rejects.toThrow(/NOT_FOUND/);
    await expect(callFn(f.tx, 'calculation_rules', { client_id:client })).rejects.toThrow(/NOT_FOUND/);
  } finally {
    await f.setup(`insert into app.user_client_access values (md5('user')::uuid,'${client}')`);
  }
  // Without a Square assignment, its calculation is not offered.
  await f.setup(`delete from src.agency_square_location where client_id='${client}'`);
  expect((await discovered()).map((c: { name: string }) => c.name)).not.toContain('cash');
});

test('partial account access hides affected names and makes a previously known pin unavailable', async () => {
  const names = async () => (await discovered()).map((r:{name:string}) => r.name);
  await f.setup(`insert into app.source_account_access(account_id,enabled,updated_by)
    values (${id('forms')},false,${id('user')})`);
  try {
    const partial = await names();
    expect(partial).toContain('expected value');
    expect(partial).not.toContain('web cpl');
    expect(partial).not.toContain('exact cpb');
    expect(await pin('web cpl','agency',1)).toMatchObject({ status:'unavailable',value:null });
  } finally {
    await f.setup(`delete from app.source_account_access where account_id=${id('forms')}`);
  }
  // Cross-source attribution is unavailable even when Meta spend is accessible.
  await f.setup(`insert into src.agency_source_account(id,client_id,platform,status)
    values (${id('blocked')},'${client}','google','active');
    insert into app.source_account_access(account_id,enabled,updated_by)
    values (${id('blocked')},false,${id('user')})`);
  try {
    expect(await names()).toContain('web cpl');
    expect(await names()).not.toContain('exact cpb');
    expect(await pin('exact cpb','agency',1)).toMatchObject({ status:'unavailable',value:null });
    const check = await f.setup(`set session authorization koup_agents_api;
      select app_private.calculation_reference_allowed('${client}',
        '{"calculation_name":"exact cpb","calculation_source":"agency","calculation_version":1}',now()) as allowed`);
    expect(check.flatMap(statement => statement.rows)).toEqual([{allowed:false}]);
  } finally {
    await f.setup(`delete from app.source_account_access where account_id=${id('blocked')};
      delete from src.agency_source_account where id=${id('blocked')}`);
  }
});

test('the API recheck accepts only the exact effective pin with its sources switched on', async () => {
  await f.setup(`reset session authorization; set session authorization koup_agents_api;
    create temp table checks as select
      app_private.calculation_reference_allowed('${client}','{"calculation_name":"web cpl","calculation_source":"agency","calculation_version":1}',now()) as current,
      app_private.calculation_reference_allowed('${client}','{"calculation_name":"dm leads","calculation_source":"agency","calculation_version":1}',now()) as stale,
      app_private.calculation_reference_allowed('${client}','{"calculation_name":"web cpl","calculation_source":"agency","calculation_version":"1"}',now()) as text_version,
      app_private.calculation_reference_allowed('${other}','{"calculation_name":"web cpl","calculation_source":"agency","calculation_version":1}',now()) as inherited;
    reset session authorization; update app.source_connection set enabled=false where platform='meta'; set session authorization koup_agents_api;
    insert into checks select
      app_private.calculation_reference_allowed('${client}','{"calculation_name":"web cpl","calculation_source":"agency","calculation_version":1}',now()),
      app_private.calculation_reference_allowed('${client}','{"calculation_name":"expected value","calculation_source":"agency","calculation_version":1}',now()),
      null, null;
    reset session authorization; update app.source_connection set enabled=true; grant select on checks to koup_ai_runtime`);
  const rows: unknown[] = [...await f.tx.unsafe('select * from checks', [])];
  expect(rows).toEqual([
    { current:true, stale:false, text_version:false, inherited:true },
    { current:false, stale:true, text_version:null, inherited:null },
  ]);
});

// 0021 copies no legacy calculation, so a reference pinned before the upgrade
// names a rule that no longer exists. If a new rule later takes the same name,
// source and version, the old reference must still fail closed.
test('a reference made before its revision existed never resolves to it', async () => {
  const pinned = '{"calculation_name":"web cpl","calculation_source":"agency","calculation_version":1}';
  await f.setup(`reset session authorization; set session authorization koup_agents_api;
    create temp table pre_upgrade as select
      app_private.calculation_reference_allowed('${client}','${pinned}',now()) as current,
      app_private.calculation_reference_allowed('${client}','${pinned}',
        (select created_at - interval '1 second' from app.business_rule_revision
          where rule_key='calc.web_cpl' and client_id is null and version=1)) as before_upgrade,
      app_private.calculation_reference_allowed('${client}','${pinned}',null) as unknown_time;
    reset session authorization; grant select on pre_upgrade to koup_ai_runtime`);
  expect([...await f.tx.unsafe('select * from pre_upgrade', [])] as Record<string, unknown>[])
    .toEqual([{ current:true, before_upgrade:false, unknown_time:false }]);
});
