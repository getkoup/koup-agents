import { afterAll, beforeAll, expect, test } from 'bun:test';
import { bookingRecords } from '@koup-agents/db';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name)
      select md5(c)::uuid,md5(case when c='foreign' then 'other' else 'meta' end)::uuid,c
      from unnest(array['DM sale','Form','foreign']) c;
    insert into src.agency_ad_group(id,campaign_id) values (md5('set')::uuid,md5('DM sale')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('ad')::uuid,md5('set')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,
      messaging_conversations,meta_lead_forms,currency)
      select md5(account)::uuid,md5('DM sale')::uuid,md5('set')::uuid,md5('ad')::uuid,day::date,amount,4,20,'USD'
      from (values ('meta','2025-03-08',20),('meta','2025-03-09',80),('other','2025-03-09',99)) v(account,day,amount);
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents)
      select md5(i::text)::uuid,md5('contact')::uuid,md5('ghl')::uuid,
        (case when i=2 then 'cancelled' else 'confirmed' end)::src.agency_appointment_status,
        case i when 7 then '2025-03-08 04:59Z' when 8 then '2025-03-10 04:00Z'
          when 2 then '2025-03-10 03:59Z' else '2025-03-08 05:00Z' end::timestamptz,
        i=9, case when i=3 then 'review' else 'structured' end,12550
      from generate_series(1,10) i;
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id,ad_group_id,ad_id)
      select '${client}',md5(i::text)::uuid,md5('contact')::uuid,'meta',case when i=5 then 'tag' else 'exact' end,
        md5(c)::uuid,case when i<=2 then md5('set')::uuid end,case when i=1 then md5('ad')::uuid end
      from (values (1,'DM sale'),(1,'DM sale'),(2,'DM sale'),(3,'DM sale'),(4,'Form'),(5,'Form'),(6,'foreign'),
        (7,'Form'),(8,'Form'),(9,'Form'),(10,'DM sale'),(10,'Form')) v(i,c)
  `);
  await f.setup(`
    insert into src.agency_square_connection values
      (md5('seller')::uuid,'production','active'),(md5('test')::uuid,'sandbox','active');
    insert into src.agency_square_location
      select loc,cid::uuid,md5(seller)::uuid,1,zone,'2025-02-01','2025-02-01','2025-03-11'
      from (values ('west','${client}','seller','America/Los_Angeles'),('east','${client}','seller','America/New_York'),
        ('other','${other}','seller','UTC'),('test','${client}','test','UTC')) v(loc,cid,seller,zone);
    insert into src.agency_square_payment values
      ('west','2025-03-08 07:59Z','COMPLETED','USD',9999),
      ('east','2025-03-08 07:59Z','COMPLETED','usd',12550),
      ('east','2025-03-10 04:00Z','COMPLETED','USD',9999),
      ('west','2025-03-10 04:00Z','COMPLETED','USD',505),
      ('west','2025-03-10 07:00Z','COMPLETED','USD',9999),
      ('west','2025-03-08 10:00Z','APPROVED','USD',9999),
      ('east','2025-03-09 13:00Z','COMPLETED','JPY',17),
      ('test','2025-03-09 13:00Z','COMPLETED','USD',9999),
      ('other','2025-03-09 13:00Z','COMPLETED','USD',9999);
    insert into src.agency_square_refund values
      ('west','2025-03-10 06:59Z','COMPLETED','USD',125),
      ('west','2025-03-10 06:59Z','COMPLETED','USD',125),
      ('east','2025-03-10 04:00Z','COMPLETED','USD',9999),
      ('west','2025-03-09 12:00Z','PENDING','USD',9999),
      ('east','2025-03-09 12:00Z','COMPLETED','KWD',1234),
      ('other','2025-03-09 12:00Z','COMPLETED','USD',9999)
  `);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

const period = { from:'2025-03-08', to:'2025-03-09' };
async function report(args: Record<string,unknown> = {}) {
  const input = TOOL_SPECS.report.schema.parse({ name:'ad_breakdown', client_id:client, ...period, ...args });
  return JSON.parse(serialize(await runTool(f.tx,'report',input)));
}

test('operational summaries keep independent sources, UTC days, and covered zeros',async()=>{
  const summary=()=>report({name:'client_summary'});
  const full=await summary();
  // Meta spend on synced account days is a known zero. A UTC day without GHL creations is unknown.
  expect(full).toMatchObject({currency:'USD',spend:100,leads:8,cpl:12.5,cac:null,
    bookings:{actual:7,figure:'observed_subtotal',coverage:'partial',observedDays:1,missingDays:1},
    prev:{spend:0,leads:0,bookings:null,cac:null},ghl:{status:'unverified',lastSyncAt:null,copyAsOf:null},
    bookingCoverage:{change:null,previous:{from:'2025-03-06',to:'2025-03-07',status:'unknown',missingDays:2}}});
  expect(full.by_day).toMatchObject([{date:'2025-03-08',spend:20,bookings:7},{date:'2025-03-09',spend:80,bookings:null}]);
  try {
    await f.setup("update app.source_connection set enabled=false where platform='ghl'");
    expect(await summary()).toMatchObject({bookings:{actual:null,coverage:'unavailable',missingDays:2},cac:null,
      prev:{bookings:null},spend:100,ghl:{status:'unavailable'},bookingCoverage:{current:{missingDates:null},change:null}});
    const offered = await runTool(f.tx,'describe_data',{client_id:client});
    for (const name of ['speed_to_lead','appointment_outcomes','stuck_opportunities','lead_sources']) {
      expect(offered).not.toHaveProperty('reports.'+name);
      await expect(report({name})).rejects.toThrow(/GHL/);
    }
    await f.setup("update app.source_connection set enabled=(platform<>'meta')");
    expect(await summary()).toMatchObject({spend:null,leads:null,cac:null,cpl:null,bookings:{actual:7},prev:{spend:null}});
  } finally {
    await f.setup("update app.source_connection set enabled=true");
  }
});

test('lead quality distinguishes empty periods from absent or incomplete connections',async()=>{
  const quality=()=>report({name:'lead_quality',from:'2025-02-01',to:'2025-02-02'});
  const discovery=()=>runTool(f.tx,'describe_data',{client_id:client});
  expect(await discovery()).toHaveProperty('reports.lead_quality');
  expect(await quality()).toMatchObject({leads:0,contacts:0,data_gap:'No leads in this range.'});
  for(const available of ['meta','ghl','neither']) {
    try {
      await f.setup(`update app.source_connection set enabled=(platform='${available}') where platform in ('meta','ghl')`);
      expect(await discovery()).not.toHaveProperty('reports.lead_quality');
      await expect(quality()).rejects.toThrow(/GHL/);
    } finally {
      await f.setup("update app.source_connection set enabled=true where platform in ('meta','ghl')");
    }
  }
});

test('stuck opportunities count includes stages beyond the displayed top 50',async()=>{
  await f.setup(`
    insert into src.agency_ghl_opportunity (id,integration_mapping_id,status,pipeline_id,pipeline_stage_id,provider_updated_at)
      select md5('stage'||i)::uuid,md5('ghl')::uuid,'open','test',i::text,'2020-01-02'
      from generate_series(1,51) i`);
  const summary=await report({name:'stuck_opportunities',stale_days:15});
  expect(summary).toMatchObject({count:51,totalStages:51,stale_days:15});
  expect(summary.by_stage).toHaveLength(50);
});

test('adding expected value to campaign rows keeps daily spend separate and reconciles selected bookings', async () => {
  const first = await report({level:'campaign',limit:1});
  expect(first).toMatchObject({ ...period, timezone:'America/New_York', totalRows:2, nextOffset:1, bookingCurrency:'USD',
    totals:{ spend:100, leads:8, bookings:4, unpriced:1, bookingValue:376.5, bookingRoas:3.765 },
    unmatched:{ bookings:3, unpriced:0, bookingValue:376.5 } });
  expect(first.rows).toMatchObject([{ name:'DM sale', spend:100, bookings:3, unpriced:1, bookingValue:251, bookingRoas:2.51 }]);
  const second = await report({level:'campaign',offset:first.nextOffset,limit:1});
  expect(second.rows).toMatchObject([{name:'Form',spend:0,bookings:1,bookingValue:125.5,bookingRoas:null}]);
  expect(second.nextOffset).toBeNull();
  expect(second.totals).toEqual(first.totals);
});

test('exact matches at each level, agency-local DST boundaries and selected statuses', async () => {
  expect((await report({level:'campaign',statuses:['confirmed']})).totals).toMatchObject({bookings:3,bookingValue:251,unpriced:1});
  expect((await report({level:'ad_set'})).totals).toMatchObject({bookings:2,bookingValue:251});
  expect((await report({level:'ad'})).totals).toMatchObject({bookings:1,bookingValue:125.5});
  expect((await report({name:'creative_performance'})).totals).toMatchObject({bookings:1,bookingValue:125.5});
  await expect(report({name:'creative_performance',level:'campaign'})).rejects.toThrow(/ad_breakdown/);
  await expect(report({client_id:other})).rejects.toThrow(/NOT_FOUND/);
});

test('scoped detail rows reconcile with the same booking IDs, price coverage and filters at every level', async () => {
  for (const level of ['campaign','ad_set','ad'] as const) {
    const table = await report({level});
    for (const row of table.rows) {
      const {rows} = await bookingRecords(f.tx,{clientId:client,...period,dimension:'source',offset:0,limit:10,
        ad:{adId:row.id,level,statuses:table.statuses}});
      expect(new Set(rows.map(item=>item.id)).size).toBe(row.bookings);
      expect(rows.length).toBe(row.bookings);
      expect(rows.filter(item=>item.value===null).length).toBe(row.unpriced);
      expect(rows.reduce((sum,item)=>sum+(item.value??0),0)).toBe(row.bookingValue);
    }
  }
});

test('partial attribution is unknown and cross-currency sums are refused', async () => {
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  try {
    const partial = await report({level:'campaign'});
    expect(partial.sources.ghlComplete).toBe(false);
    expect(partial.unmatched).toBeNull();
    expect(partial.rows[0]).toMatchObject({spend:100,bookings:null,bookingValue:null,bookingRoas:null,unpriced:null,cac:null});
    expect(partial.warning).toBeTruthy();
    await f.setup("update src.agency_ad_performance_daily set currency='CAD' where date='2025-03-08'");
    await expect(report({level:'campaign'})).rejects.toThrow(/currencies/);
    await expect(report({name:'client_summary'})).rejects.toThrow(/currencies/);
    await f.setup("update app.source_connection set enabled=false where platform='meta'");
    expect(await report({level:'campaign'})).toMatchObject({totals:null,unmatched:null,rows:[],sources:{visibleMetaAccounts:0}});
  } finally {
    await f.setup("update app.source_connection set enabled=true; update src.agency_ad_performance_daily set currency='USD'");
  }
});

test('Meta leads choose conversations, website leads or instant forms once per performance row', async () => {
  await f.setup(`
    insert into src.agency_ad_group(id,campaign_id,destination_type)
      select md5(kind)::uuid,md5('Form')::uuid,kind from unnest(array['WEBSITE','ON_AD','UNDEFINED']) kind;
    update src.agency_campaign set objective='OUTCOME_LEADS' where name='Form';
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,date,leads,meta_lead_forms,currency)
      select md5('meta')::uuid,md5('Form')::uuid,md5(kind)::uuid,'2025-03-09',7,forms,'USD'
      from (values ('WEBSITE',1),('ON_AD',2),('UNDEFINED',0),('UNDEFINED',3)) v(kind,forms)
  `);
  expect((await report({level:'campaign'})).totals.leads).toBe(8+7+2+7+3);
  await f.setup("update src.agency_ad_performance_daily set date='2024-01-01' where campaign_id=md5('Form')::uuid");
});

test('Square totals use assigned production locations, local event days and independent refund records', async () => {
  const args = {name:'square_payments'};
  const result = await report(args);
  expect(result).toMatchObject({...period,status:'covered',coverage:{locations:2,behind:0,unsynced:0}});
  expect(await report({...args,from:'2023-03-01',to:'2023-03-02'})).toMatchObject({status:'partial',coverage:{beforeBackfill:2},rows:[]});
  expect(await report({...args,from:'2025-03-01',to:'2025-03-02'})).toMatchObject({status:'covered',rows:[]});
  expect(result.rows).toEqual([
    {currency:'JPY',payments:1,refunds:0,gross:'17',refunded:'0',netCollected:'17'},
    {currency:'KWD',payments:0,refunds:1,gross:'0.000',refunded:'1.234',netCollected:'-1.234'},
    {currency:'USD',payments:2,refunds:2,gross:'130.55',refunded:'2.50',netCollected:'128.05'},
  ]);
  await expect(report({...args,client_id:other})).rejects.toThrow(/NOT_FOUND/);
  await expect(report({...args,level:'campaign'})).rejects.toThrow(/ad_breakdown/);
  await expect(report({...args,statuses:['confirmed']})).rejects.toThrow(/status filters/);
  await expect(f.db.query('select * from src.agency_square_payment')).rejects.toThrow(/permission denied/);
});

test('Square flags stale, blocked, disabled and unreadable sources without inventing zero', async () => {
  const args={name:'square_payments'};
  await f.setup(`
    update src.agency_square_connection set status='needs_reauth';
    update src.agency_square_location set last_synced_at=null,backfill_through=null where id='east';
    update src.agency_square_location set last_synced_at='2025-03-09' where id='west'
  `);
  const partial = await report(args);
  expect(partial).toMatchObject({status:'partial',coverage:{locations:2,reconnect:2,unsynced:1,backfilling:1,behind:1}});
  expect(partial.warning).toBeTruthy();
  await f.setup("update src.agency_square_location set client_id=null where id in ('west','east')");
  expect(await report(args)).toMatchObject({status:'unassigned',rows:null});
  await f.setup(`update src.agency_square_location set client_id='${client}' where id in ('west','east')`);
  await f.setup("insert into app.source_account_access(account_id,enabled,updated_by) values(md5('seller')::uuid,false,md5('user')::uuid)");
  expect(await report(args)).toMatchObject({status:'disabled_connections',rows:null});
  await f.setup("update app.optional_source_connection set enabled=false");
  expect(await report(args)).toMatchObject({status:'disabled',rows:null});
  await f.setup(`update app.optional_source_connection set enabled=true;
    update app.source_account_access set enabled=true;
    alter table src.agency_square_refund owner to postgres`);
  expect(await report(args)).toMatchObject({status:'source_access_required',rows:null});
  await f.setup(`set session authorization koup_agents_api;
    do $$begin if app_private.square_accessible() then raise exception 'unexpected Square access'; end if; end$$;
    set session authorization postgres;
    grant select on src.agency_square_refund to koup_agents_owner;
    update src.agency_square_connection set status='active';
    update src.agency_square_location set last_synced_at='2025-03-11',backfill_through='2025-02-01'`);

});

test('scoped discovery, a campaign value follow-up and a clarification about collections keep the requested period', async () => {
  const discover = TOOL_SPECS.describe_data.schema.parse({client_id:client});
  const catalog = JSON.parse(serialize(await runTool(f.tx,'describe_data',discover)));
  expect(catalog.truncated).toBeUndefined();
  expect(catalog.coverage).toMatchObject({timezone:'America/New_York',metaComplete:true,ghlComplete:true,
    attributionAvailable:true,square:{status:'assigned',coverage:{locations:2}}});
  expect(catalog.coverage.square.rows).toBeUndefined();
  expect(catalog.reports.ad_breakdown).toBeTruthy();
  expect(catalog.reports.square_payments).toBeTruthy();
  expect(catalog.reports.creative_uploads).toBeUndefined();
  expect(catalog.views.some((v:{name:string}) => v.name.includes('square'))).toBe(false);
  await expect(runTool(f.tx,'query_data',{view:'square_payments'})).rejects.toThrow(/Unknown view/);
  await expect(runTool(f.tx,'describe_data',{client_id:other})).rejects.toThrow(/NOT_FOUND/);
  const table = await report({level:'campaign',statuses:['confirmed']});
  const revision = {update_of:3,level:table.level,from:table.from,to:table.to,statuses:table.statuses};
  const updated = await report(revision);
  expect(updated.rows).toEqual(table.rows);
  expect(updated.totals.bookingValue).toBe(251);
  await expect(report({update_of:3})).rejects.toThrow(/Repeat/);
  await expect(report({update_of:3,level:'campaign'})).rejects.toThrow(/statuses/);
  await expect(report({update_of:3,name:'creative_performance'})).rejects.toThrow(/statuses/);
  const all = await report({level:'campaign'});
  expect((await report({update_of:3,level:'campaign',statuses:all.statuses})).rows).toEqual(all.rows);
  const collected = await report({name:'square_payments',from:updated.from,to:updated.to});
  expect(collected).toMatchObject({...period,status:'covered'});
  expect(collected.rows[2]).toMatchObject({currency:'USD',netCollected:'128.05'});
  expect(collected.rows[2]).not.toHaveProperty('campaign_id');
});

test('discovery and direct calls recheck tool and client access on every request', async () => {
  const discover = async () => JSON.parse(serialize(await runTool(f.tx,'describe_data',{client_id:client})));
  await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}')
    on conflict(user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
  try {
    const reportOnly = await discover();
    expect(reportOnly.views).toEqual([]);
    expect(reportOnly.reports.record_list).toBeUndefined();
    expect(reportOnly.reports.ad_breakdown).toBeTruthy();
    await expect(runTool(f.tx,'describe_data',{view:'appointments'})).rejects.toThrow(/Query access/);
    await f.setup("update app.specialist_access set disabled_tools='{report}'");
    const queryOnly = await discover();
    expect(queryOnly.views.length).toBeGreaterThan(0);
    expect(queryOnly.reports).toEqual({});
    expect(queryOnly.coverage.square).toBeUndefined();
    await expect(report({name:'square_payments'})).rejects.toThrow(/ACCESS_DENIED/);
    await expect(f.db.query('select app_mcp.square_payments($1::jsonb)',[JSON.stringify({client_id:client,...period})])).rejects.toThrow(/ACCESS_DENIED/);
    await f.setup("update app.specialist_access set disabled_tools='{}'; update app.run_token set revoked_at=now()");
    await expect(discover()).rejects.toThrow(/TOKEN_INVALID/);
    await expect(report({level:'campaign'})).rejects.toThrow(/TOKEN_INVALID/);
  } finally {
    await f.setup("update app.specialist_access set disabled_tools='{}'; update app.run_token set revoked_at=null");
  }
});

test('private lists give chat full-period counts and UTC daily pages without individual records', async () => {
  await f.setup(`
    insert into src.agency_ghl_contact(id,integration_mapping_id,external_id,provider_created_at)
      select md5(i::text)::uuid,md5('ghl')::uuid,'private','2025-03-08 23:59Z'::timestamptz + i*interval '1 minute'
      from generate_series(0,2) i;
    insert into src.agency_lead(id,source_account_id,occurred_at)
      select gen_random_uuid(),md5(account)::uuid,stamp::timestamptz
      from (values ('meta','2025-03-08'),('other','2025-03-08'),('meta','2025-03-10')) v(account,stamp)
  `);
  const args = {name:'record_list',entity:'contact',limit:1};
  const first = await report(args);
  expect(first).toMatchObject({total:3,offset:0,nextOffset:1});
  expect(first.rows).toEqual([{day:'2025-03-08',count:1}]);
  const second = await report({...args,offset:first.nextOffset});
  expect(second).toMatchObject({total:3,nextOffset:null,rows:[{day:'2025-03-09',count:2}]});
  expect(await report({...args,entity:'lead'})).toMatchObject({total:1,rows:[{day:'2025-03-08',count:1}]});
});

test('unknown currency on any nonzero spend blocks both Meta reports, even with a USD roster', async () => {
  const both = [{level:'campaign'}, {name:'creative_performance'}];
  try {
    await f.setup("update src.agency_ad_performance_daily set currency=null where date='2025-03-08'");
    for (const args of both) await expect(report(args)).rejects.toThrow(/missing or unrecognized currency/);
    await f.setup("update src.agency_ad_performance_daily set currency=null");
    for (const args of both) await expect(report(args)).rejects.toThrow(/missing or unrecognized currency/);
  } finally {
    await f.setup("update src.agency_ad_performance_daily set currency='USD'");
  }
});

test('never-synced and stale spend accounts cannot turn missing daily rows into zeros', async () => {
  const empty = {from:'2025-03-01',to:'2025-03-02'};
  const both = [{level:'campaign'}, {name:'creative_performance'}];
  try {
    for (const args of both) {
      const fresh = await report({...args,...empty});
      expect(fresh).toMatchObject({sources:{metaComplete:true,metaSync:'synced'},totals:{spend:0,leads:0}});
      expect(fresh.warning).toBeUndefined();
      const stale = await report({...args,from:'2025-03-12',to:'2025-03-13'});
      expect(stale).toMatchObject({sources:{metaComplete:false,metaSync:'behind'},totals:{spend:null,leads:null}});
      expect(stale.warning).toContain('end day');
    }
    await f.setup("update src.agency_source_account set last_synced_at=null where id=md5('meta')::uuid");
    for (const args of both) {
      const missing = await report({...args,...empty});
      expect(missing).toMatchObject({sources:{metaComplete:false,metaSync:'unsynced'},totals:{spend:null,leads:null}});
      expect(missing.warning).toContain('never synced');
      const observed = await report(args);
      expect(observed.totals).toMatchObject({spend:100,leads:8,bookingRoas:null});
    }
    expect(await runTool(f.tx,'describe_data',{client_id:client})).toMatchObject({
      coverage:{metaSync:'unsynced',unsyncedMetaAccounts:1,oldestMetaSync:null}});
  } finally {
    await f.setup("update src.agency_source_account set last_synced_at='2025-03-11' where id=md5('meta')::uuid");
  }
});

test('Google and lead-form-only accounts cannot establish Meta spend or attribution coverage', async () => {
  try {
    for (const [platform,connector] of [['google','google_ads'],['facebook','facebook_leads']]) {
      await f.setup(`update src.agency_source_account set platform='${platform}',connector='${connector}' where id=md5('meta')::uuid`);
      const unavailable = {visibleMetaAccounts:0,metaSync:'unavailable',metaComplete:false,ghlComplete:true,attributionAvailable:false};
      expect(await runTool(f.tx,'describe_data',{client_id:client})).toMatchObject({coverage:unavailable});
      expect(await report({level:'campaign'})).toMatchObject({sources:unavailable,totals:null,rows:[]});
      expect(await report({name:'creative_performance'})).toMatchObject({sources:unavailable,totals:{spend:null,bookings:null},rows:[]});
    }
  } finally {
    await f.setup("update src.agency_source_account set platform='facebook',connector='facebook' where id=md5('meta')::uuid");
  }
});

test('daily summary separates unknown booking days from known zeros in both windows, grants and independent sources', async () => {
  // Current 10-12 Feb, preceding 7-9 Feb. UTC creation days.
  await f.setup(`
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents)
      select md5('summary'||n)::uuid,md5('contact')::uuid,md5('ghl')::uuid,status::src.agency_appointment_status,
        stamp::timestamptz,deleted,'structured',100
      from (values (1,'confirmed','2025-02-10 00:00Z',false),(2,'new','2025-02-10 23:59Z',false),
        (3,'cancelled','2025-02-10 12:00Z',false),(4,'cancelled','2025-02-11 00:00Z',false),
        (5,'confirmed','2025-02-12 12:00Z',true),(6,'confirmed','2025-02-07 12:00Z',false),
        (7,'confirmed','2025-02-08 12:00Z',true),(8,'showed','2025-02-09 23:59Z',false)) v(n,status,stamp,deleted)`);
  const summary = (from:string,to:string) => report({name:'client_summary',from,to});
  try {
    const mixed = await summary('2025-02-10','2025-02-12');
    expect(mixed.by_day.map((d:{bookings:number|null})=>d.bookings)).toEqual([2,0,null]);
    expect(mixed).toMatchObject({spend:0,leads:0,cpl:null,cac:null,
      bookings:{actual:2,figure:'observed_subtotal',coverage:'partial',observedDays:2,missingDays:1},
      prev:{spend:0,bookings:2,cac:null},
      bookingCoverage:{change:null,
        current:{from:'2025-02-10',to:'2025-02-12',bookings:2,observedDays:2,missingDays:1,missingDates:['2025-02-12']},
        previous:{from:'2025-02-07',to:'2025-02-09',figure:'observed_subtotal',bookings:2,missingDates:['2025-02-08']}}});
    // CAC is independent for each window. A delta needs both.
    expect(await summary('2025-02-09','2025-02-10')).toMatchObject({cac:0,prev:{cac:null},
      bookingCoverage:{change:null,current:{status:'complete'},previous:{status:'partial'}}});
    expect(await summary('2025-02-11','2025-02-12')).toMatchObject({cac:null,prev:{cac:0},
      bookingCoverage:{change:null,current:{status:'partial'},previous:{status:'complete'}}});
    // Both finished, fully observed windows support change.
    expect(await summary('2025-02-10','2025-02-10')).toMatchObject({cac:0,bookings:{actual:2,figure:'observed_total',coverage:'complete'},
      prev:{bookings:1,cac:0},bookingCoverage:{change:1,current:{finished:true},previous:{finished:true,status:'complete',missingDays:0}}});
    // All-cancelled creations are an observed zero, not unknown.
    expect(await summary('2025-02-11','2025-02-11')).toMatchObject({bookings:{actual:0,coverage:'complete'},
      prev:{bookings:2},bookingCoverage:{change:-2}});
    // A deleted-only day stays unknown against an all-cancelled observed zero.
    expect(await summary('2025-02-12','2025-02-12')).toMatchObject({bookings:{actual:null,figure:'unknown',coverage:'unknown'},
      prev:{bookings:0},bookingCoverage:{change:null,current:{bookings:null,missingDates:['2025-02-12']}}});

    await f.setup(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}')
      on conflict(user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
    expect(await summary('2025-02-10','2025-02-12')).toMatchObject({bookings:{actual:2,coverage:'partial'}});
    await f.setup("update app.specialist_access set disabled_tools='{report}'");
    await expect(summary('2025-02-10','2025-02-12')).rejects.toThrow(/ACCESS_DENIED/);
    await f.setup("update app.specialist_access set disabled_tools='{}'");

    await f.setup("update app.source_connection set enabled=false where platform='meta'");
    expect(await summary('2025-02-10','2025-02-12')).toMatchObject({spend:null,leads:null,cac:null,
      bookings:{actual:2,coverage:'partial'},prev:{spend:null,bookings:2},ghl:{status:'unverified'}});
    expect(await summary('2025-02-10','2025-02-10')).toMatchObject({cac:null,prev:{cac:null},bookingCoverage:{change:1}});
    await f.setup("update app.source_connection set enabled=(platform<>'ghl')");
    expect(await summary('2025-02-10','2025-02-12')).toMatchObject({spend:0,leads:0,
      bookings:{actual:null,coverage:'unavailable'},ghl:{status:'unavailable'},prev:{spend:0,bookings:null}});
    await f.setup(`update app.source_connection set enabled=false where platform in ('meta','ghl');
      update app.specialist_access set disabled_tools='{query_data}';
      insert into src.agency_client_settings(client_id,daily_booking_goal) values ('${client}',5)`);
    const discover = () => runTool(f.tx,'describe_data',{client_id:client});
    expect(await discover()).toHaveProperty('reports.client_summary');
    expect(await summary('2025-02-10','2025-02-12')).toMatchObject({spend:null,leads:null,cac:null,
      bookings:{actual:null,goal:15,coverage:'unavailable'},ghl:{status:'unavailable'},bookingCoverage:{change:null}});
    await f.setup(`update src.agency_client_settings set daily_booking_goal=null where client_id='${client}'`);
    expect(await discover()).not.toHaveProperty('reports.client_summary');
  } finally {
    await f.setup(`update app.source_connection set enabled=true; update app.specialist_access set disabled_tools='{}';
      delete from src.agency_client_settings where client_id='${client}';
      delete from src.agency_ghl_appointment where id in (select md5('summary'||n)::uuid from generate_series(1,8) n)`);
  }
});

test('observed UTC days can be unfinished even when GHL is connected', async () => {
  const today = new Date().toISOString().slice(0,10);
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0,10);
  await f.setup(`
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted)
      select md5('unfinished'||n)::uuid,md5('contact')::uuid,md5('ghl')::uuid,'confirmed',
        (('${today}'::date+n)::timestamp at time zone 'UTC'),false from generate_series(-1,1) n`);
  try {
    for (const date of [today,tomorrow]) {
      const summary = await report({name:'client_summary',from:date,to:date});
      expect(summary.bookingCoverage.change).toBeNull();
      expect(summary).toMatchObject({ghl:{status:'unverified'},bookings:{actual:1},
        bookingCoverage:{current:{status:'complete',finished:false},previous:{status:'complete',finished:date===today}}});
    }
  } finally {
    await f.setup("delete from src.agency_ghl_appointment where id in (select md5('unfinished'||n)::uuid from generate_series(-1,1) n)");
  }
});

test('client_summary fits 92 UTC days plus both missing-date lists on the wire', async () => {
  const args = TOOL_SPECS.report.schema.parse({name:'client_summary',client_id:client,from:'2024-10-01',to:'2024-12-31'});
  const wire = serialize(await runTool(f.tx,'report',args));
  expect(wire.length).toBeLessThanOrEqual(20_000);
  const summary = JSON.parse(wire);
  expect(summary.truncated).toBeUndefined();
  expect(summary.by_day).toHaveLength(92);
  expect(summary.bookingCoverage.current.missingDates).toHaveLength(92);
  expect(summary.bookingCoverage.previous.missingDates).toHaveLength(92);
  expect(summary.bookingCoverage.change).toBeNull();
  await expect(report({...args,to:'2025-01-01'})).rejects.toThrow(/92 days/);
});

// Eval E04: the models pass timezone to every report. Only booking_counts and performance_review use it; the others
// accept and ignore it (never a rejection, so no retry loop trips the server's pause) and say which clock they use.
test('a timezone passed to a report without a selectable clock is ignored with a clock note, figures unchanged', async () => {
  const { REPORT_ARGUMENTS, REPORT_CLOCKS, TIMEZONE_REPORTS, reportArgumentsHint, schemaErrorMessage } = await import('../src/schemas');
  const plain = await report({level:'campaign'});
  const zoned = await report({level:'campaign', timezone:'America/Denver'});
  expect(plain.clockNote).toBeUndefined();
  expect(Object.keys(zoned)[0]).toBe('clockNote');
  expect(zoned.clockNote).toBe('timezone "America/Denver" was not used: ad_breakdown has a fixed clock. Its figures use Meta reporting days '
    + 'of each ad account, and GHL creation days in the agency timezone given in its timezone field. Say so when you give them; '
    + 'only booking_counts and performance_review take a timezone.');
  const { clockNote: _n, ...rest } = zoned;
  expect(rest).toEqual(plain);
  expect(zoned.timezone).toBe('America/New_York');
  // Every report has an argument list, and every report that ignores timezone has a clock to name.
  // The schema's report names are exactly the keys of the argument table.
  for (const name of ['calculation','square_payments','record_list','creative_uploads','booking_counts','booking_breakdown','creative_performance',
    'client_summary','performance_review','ad_breakdown','speed_to_lead','appointment_outcomes','stuck_opportunities','lead_quality','lead_sources'])
    expect(Object.keys(REPORT_ARGUMENTS), name).toContain(name);
  expect(Object.keys(REPORT_ARGUMENTS)).toHaveLength(15);
  for (const name of Object.keys(REPORT_ARGUMENTS)) {
    expect(TOOL_SPECS.report.schema.safeParse({name, client_id:client, timezone:'UTC'}).success, name)
      .toBe(name !== 'calculation'); // calculation still needs its pin; the timezone alone is not the problem
    if (!TIMEZONE_REPORTS.includes(name as never)) expect(REPORT_CLOCKS[name as keyof typeof REPORT_CLOCKS], name).toBeTruthy();
  }
  // Square totals and client summary also answer with their clock rather than failing.
  expect((await report({name:'square_payments', level:undefined, timezone:'America/Denver'})).clockNote).toContain("each Square location's local day");
  expect((await report({name:'client_summary', timezone:'America/Denver'})).clockNote).toContain('GHL creation time on UTC days');
  // A rejected argument names what is wrong and everything the report accepts.
  expect(reportArgumentsHint({name:'square_payments', client_id:client, level:'campaign', limit:3}))
    .toBe('square_payments does not take level and limit. Report square_payments accepts client_id, from, to, update_of and timezone (ignored) only.');
  expect(reportArgumentsHint({name:'performance_review', client_id:client}))
    .toBe('Report performance_review accepts client_id, from, to and timezone only.');
  await expect(report({name:'square_payments', level:'campaign'})).rejects.toThrow(
    /^Use ad_breakdown with the requested level for campaign, ad set or ad metrics\. square_payments does not take level\. Report square_payments accepts client_id, from, to, update_of and timezone \(ignored\) only\.$/);
  await expect(runTool(f.tx,'report',{name:'booking_breakdown',client_id:client,...period,statuses:['new']})).rejects.toThrow(
    /Group bookings by source, status, service or day\. booking_breakdown does not take statuses\. Report booking_breakdown accepts client_id, dimension, from, to, offset, limit, update_of and timezone \(ignored\) only\./);
  // The schema path (the MCP server) appends the same list.
  const parsed = TOOL_SPECS.report.schema.safeParse({name:'performance_review', client_id:client, limit:5});
  expect(parsed.success).toBe(false);
  expect(schemaErrorMessage('report', {name:'performance_review', client_id:client, limit:5}, parsed.error!.issues))
    .toMatch(/performance_review does not take limit\. Report performance_review accepts client_id, from, to and timezone only\.$/);
});
