import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { VIEWS } from '../src/catalog';
import { TOOL_SPECS } from '../src/schemas';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => { f = await reportFixture(); }, 20_000);
afterAll(async () => { await f?.db.close(); });
beforeEach(async () => { await f.db.exec('begin'); });
afterEach(async () => { await f.db.exec('rollback'); });

async function discover(args: {client_id?:string; view?:string} = {client_id:client}) {
  const result = await runTool(f.tx,'describe_data',TOOL_SPECS.describe_data.schema.parse(args));
  const text = serialize(result);
  expect(text.length).toBeLessThanOrEqual(20_000);
  expect(text).toBe(JSON.stringify(result));
  expect(text).not.toContain(other);
  return JSON.parse(text);
}
const names = (catalog: {views:{name:string}[]}) => catalog.views.map(v => v.name);
const report = (name:string, day:string) => runTool(f.tx,'report',
  TOOL_SPECS.report.schema.parse({client_id:client,name,from:day,to:day}));

test('full roster fits the wire format with every report, every view and typed fields on demand', async () => {
  await f.setup(`
    insert into app.agent(id,name,kind,access_group,description,sort) values ('meta_manager','Meta','ai','analyst','Test',2);
    insert into app.agent_tool values ('meta_manager','report');
    insert into src.agency_square_connection values (md5('seller')::uuid,'production','active');
    insert into src.agency_square_location values
      ('west','${client}',md5('seller')::uuid,1,'America/Denver','2025-02-01','2025-02-01',null);
    update src.agency_setting set reporting_timezone=repeat('x',25000) where id=1;
    update app.client_roster set name=repeat('z',25000) where client_id='${client}'`);
  const general = await discover({});
  expect(general.scope).toContain('resolve_client');
  expect(general.coverage).toBeUndefined();
  const catalog = await discover();
  expect(catalog.coverage).toMatchObject({client_id:client,timezone:null,square:{status:'partial'}});
  expect(catalog.coverage.square.rows).toBeUndefined();
  // Named calculations are offered only alongside approved names for this client.
  expect(Object.keys(catalog.reports).sort()).toEqual(TOOL_SPECS.report.schema.shape.name.options.filter(n => n !== 'calculation').sort());
  expect(names(catalog)).toEqual(VIEWS.map(v=>v.name));
  expect(catalog.views[0].columns).toBeUndefined();
  expect(catalog.relationships.ads).toContain('ad_sets.campaign_id');
  expect(catalog.relationships.ghl).toContain('appointments.contact_id');
  for (const v of VIEWS) {
    const detail = await discover({client_id:client,view:v.name});
    expect(detail.views).toEqual([{name:v.name, description:v.description, requires:v.requires,
      columns:v.columns.map(({name,type,description}) => ({name,type,description}))}]);
    expect(detail.reports).toBeUndefined();
    expect(detail.coverage).toBeUndefined();
  }
  await expect(discover({client_id:client,view:'booking_clocks'})).rejects.toThrow('Unknown view');
  await expect(discover({client_id:other,view:'appointments'})).rejects.toThrow('NOT_FOUND');
});

test('discovery separates the client calendar, agency attribution and ad cutoff from coverage and observed zero', async () => {
  await f.setup(`
    update src.agency_integration_mapping set timezone='America/Denver';
    insert into src.agency_ghl_appointment(id,integration_mapping_id,status,provider_created_at,deleted,analytics_lead_source)
      values (md5('a')::uuid,md5('ghl')::uuid,'new','2025-03-10 03:00Z',false,'DM lead')`);
  const catalog = await discover();
  expect(catalog.coverage).toMatchObject({clientTimezone:'America/Denver',clientYesterday:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    timezone:'America/New_York',data_as_of:'2025-03-09',periodChecked:false,ghlComplete:true,ghlSync:'unverified',copyAsOf:null});
  expect(catalog.reportGuide).toContain('both from and to');
  expect(catalog.reports.booking_counts).toContain('local day');
  expect(catalog.reports.booking_breakdown).toContain('UTC');
  expect(catalog.reports.booking_breakdown).toContain('each groups[] UTC day carries its own. Absent days are unobserved');
  expect(catalog.sources.ghl).toContain('cannot establish first-time');
  expect(catalog.sources.koup).toContain('unknown');
  expect(await report('booking_counts','2025-03-09')).toMatchObject({totals:{created:1,cancelled:0},coverage:{status:'unverified'}});
  expect(await report('booking_counts','2025-03-10')).toMatchObject({totals:{created:null,cancelled:null}});
  expect(await report('booking_breakdown','2025-03-10')).toMatchObject({dm:1});
  expect(await report('ad_breakdown','2025-03-09')).toMatchObject({totals:{spend:0}});
  expect(await report('ad_breakdown','2025-03-11')).toMatchObject({sources:{metaSync:'behind'},totals:{spend:null}});
  await f.setup(`insert into src.agency_integration_mapping(id,client_id,provider,timezone)
    values (md5('second')::uuid,'${client}','ghl','America/Chicago')`);
  expect((await discover()).coverage).toMatchObject({ghlComplete:true,clientTimezone:null,clientYesterday:null});
});

test('discovery separates unseen winner evidence from duplicate IDs, DM credit and missing booking fields', async () => {
  const catalog = await discover();
  expect(catalog.coverage.attributionAvailable).toBe(true);
  const attribution = String(catalog.sources.attribution);
  expect(attribution).toContain('Conflicting duplicate stored IDs cannot receive credit at that level.');
  expect(attribution).toContain("Exact means Platform's stored winning match. A winner can still have a conflicting signal from another channel.");
  expect(attribution).toContain('cannot check that conflict, first touch or full evidence, and never infers DM credit');
  expect(attribution).not.toMatch(/conflict (was|occurred|found)|confiden/i);
  for (const name of ['ad_breakdown','creative_performance']) expect(catalog.reports[name]).toBeTruthy();
  expect(catalog.reports.ad_breakdown).toContain("Exact is Platform's stored winning match. Other-channel conflict, first touch and full evidence cannot be checked.");
  expect(catalog.reports.creative_performance).toContain('attribution limits as ad_breakdown');
  expect(catalog.relationships.attribution).toContain('Other-channel conflict, first touch and evidence text are not exposed.');
  const ghl = String(catalog.sources.ghl);
  expect(ghl).toContain('Service may be known even when a booking is unpriced.');
  expect(ghl).toContain('Only structured prices contribute to expected USD value. Count unpriced bookings separately');
  expect(ghl).toContain('Vehicle or model, deposit notes and parse-failure details are unavailable.');
  const appointments = (await discover({client_id:client,view:'appointments'})).views[0];
  expect(appointments.description).toContain('Service and category can be present without a structured price.');
  expect(appointments.columns.map((c: {name:string}) => c.name)).not.toContain('vehicle');
  expect(appointments.columns.find((c: {name:string}) => c.name === 'booking_value_cents').description).toContain('no parse-failure reason');
  expect((await discover({client_id:client,view:'attribution'})).views[0].description).toContain('first touch and evidence text are not included');
  // Without attribution coverage the attribution source note is withheld, as before.
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  const partial = await discover();
  expect(partial.coverage.attributionAvailable).toBe(false);
  expect(partial.sources.attribution).toBeUndefined();
  expect(partial.relationships.attribution).toBeUndefined();
});

test('message schema describes the enforced client and date filters without reading messages', async () => {
  const detail = await discover({client_id:client,view:'messages'});
  expect(detail.views[0].requires).toEqual(['client_id','date_range']);
  expect(detail.queryGuide).toContain('date_added between');
  const filter = {column:'client_id',op:'eq',value:client};
  const query = (filters:unknown[]) => runTool(f.tx,'query_data',TOOL_SPECS.query_data.schema.parse({view:'messages',filters}));
  await expect(query([])).rejects.toThrow('eq filter');
  await expect(query([filter])).rejects.toThrow('between filter');
  await expect(query([filter,{column:'date_added',op:'between',value:['2025-01-01','2025-05-01']}])).rejects.toThrow('92 days');
});

test('report-only discovery offers aggregates without access to the underlying ad or GHL facts', async () => {
  await f.setup(`
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}');
    revoke select on koup_data.source_accounts,koup_data.appointments,koup_data.contacts,koup_data.messages,
      koup_data.opportunities,koup_data.leads,koup_data.daily_bookings,koup_data.attribution,koup_data.ad_daily,
      koup_data.campaigns,koup_data.ads,koup_data.ad_sets,koup_data.ad_creatives from koup_ai_runtime`);
  const catalog = await discover();
  expect(catalog).toMatchObject({access:{query:false,report:true},views:[],reports:{booking_counts:expect.any(String)}});
  expect(JSON.stringify(catalog)).not.toMatch(/record_list|queryGuide|relationships|contact_id|body_masked|booking_value_cents|appointment_id|analytics_/);
  // Evidence limits stay in prose only, with no schema.
  expect(catalog.sources.attribution).toContain('cannot check that conflict, first touch or full evidence');
  expect(catalog.sources.ghl).toContain('Vehicle or model, deposit notes and parse-failure details are unavailable.');
  await expect(discover({client_id:client,view:'appointments'})).rejects.toThrow('Query access');
  await expect(runTool(f.tx,'query_data',{view:'clients'})).rejects.toThrow('ACCESS_DENIED');
});

test('revocation removes reports, then all data options, then discovery itself', async () => {
  expect((await discover()).reports.booking_counts).toBeTruthy();
  await f.setup(`
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}');
    revoke execute on function app_mcp.square_payments(jsonb) from koup_ai_runtime`);
  const queries = await discover();
  expect(queries.reports).toEqual({});
  expect(names(queries)).toContain('appointments');
  expect(JSON.stringify(queries)).not.toMatch(/booking_counts|square|record_list|creative_uploads/i);
  await f.setup("update app.specialist_access set disabled_tools='{query_data,report}'; revoke select on koup_data.clients from koup_ai_runtime");
  expect(await discover()).toEqual({access:{report:false,query:false,uploads:false},reports:{},views:[],sources:{}});
  await f.setup("update app.specialist_access set disabled_tools='{describe_data}'");
  await expect(discover()).rejects.toThrow('ACCESS_DENIED');
});

test('query-only discovery never reads the internal booking clock after report revocation', async () => {
  await f.setup("update src.agency_integration_mapping set timezone='America/Denver'");
  expect((await discover()).coverage.clientTimezone).toBe('America/Denver');
  await f.setup(`
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}');
    revoke select on koup_data.booking_clocks from koup_ai_runtime`);
  const catalog = await discover();
  expect(catalog.access).toMatchObject({query:true,report:false});
  expect(catalog.coverage).toMatchObject({ghlComplete:true,clientTimezone:null,clientYesterday:null});
  expect(names(catalog)).toContain('appointments');
  expect(names(catalog)).not.toContain('booking_clocks');
  await expect(report('booking_counts','2025-03-09')).rejects.toThrow('ACCESS_DENIED');
});

test('report-only discovery retains the client goal when both delivery and booking sources are off', async () => {
  await f.setup(`
    update app.source_connection set enabled=false where platform in ('meta','ghl');
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{query_data}')`);
  expect((await discover()).reports).toEqual({});
  await f.setup(`insert into src.agency_client_settings(client_id,daily_booking_goal) values ('${client}',10)`);
  expect(await report('client_summary','2025-03-09')).toMatchObject({bookings:{actual:null,goal:10},spend:null,leads:null});
  const catalog = await discover();
  expect(catalog.views).toEqual([]);
  expect(catalog.reports).toEqual({client_summary:expect.stringMatching(/goal.*only.*bookings.*spend.*leads.*unavailable/i)});
  await f.setup("update app.specialist_access set disabled_tools='{report}'");
  const queryOnly = await discover();
  expect(queryOnly.reports).toEqual({});
  await f.setup("update src.agency_client_settings set daily_booking_goal=null");
  expect(await discover()).toEqual(queryOnly);
});

test('a missing location suppresses full GHL options while supported Meta delivery survives', async () => {
  await f.setup(`
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('second')::uuid,'${client}','ghl');
    insert into app.source_account_access(account_id,enabled,updated_by) values(md5('second')::uuid,false,md5('user')::uuid)`);
  const catalog = await discover();
  expect(catalog.coverage).toMatchObject({ghlComplete:false,attributionAvailable:false,clientTimezone:null});
  expect(catalog.reports).toMatchObject({ad_breakdown:expect.any(String),client_summary:expect.any(String)});
  expect(catalog.reports.record_list).not.toContain('contact');
  expect(catalog.reports.booking_counts).toBeUndefined();
  expect(catalog.reports.lead_quality).toBeUndefined();
  expect(names(catalog)).not.toContain('daily_bookings');
  expect(names(catalog)).not.toContain('attribution');
  await expect(discover({client_id:client,view:'appointments'})).rejects.toThrow('incomplete');
});

test('partial delivery, form-only Meta and source switches expose different permitted options', async () => {
  await f.setup(`
    insert into src.agency_source_account(id,client_id,platform,status,data_provider,connector)
      values (md5('forms')::uuid,'${client}','facebook','active','windsor','facebook_leads');
    insert into app.source_account_access(account_id,enabled,updated_by) values(md5('forms')::uuid,false,md5('user')::uuid)`);
  const partial = await discover();
  expect(partial.coverage).toMatchObject({visibleMetaAccounts:1,metaComplete:false,attributionAvailable:false});
  expect(partial.reports.ad_breakdown).toBeTruthy();
  expect(partial.reports.record_list).not.toContain('lead');
  await f.setup("update app.source_account_access set enabled=true; update src.agency_source_account set status='inactive' where id=md5('meta')::uuid");
  const forms = await discover();
  expect(forms.coverage).toMatchObject({metaConnectionsComplete:true,metaSync:'unavailable',attributionAvailable:false});
  expect(forms.reports.ad_breakdown).toBeUndefined();
  expect(forms.reports.creative_performance).toBeUndefined();
  expect(forms.reports.record_list).toContain('lead');
  expect(forms.reports.lead_quality).toBeTruthy();
  await f.setup("update app.source_connection set enabled=false where platform='meta'");
  const ghl = await discover();
  expect(ghl.reports.client_summary).toBeTruthy();
  expect(ghl.reports.booking_counts).toBeTruthy();
  expect(ghl.reports.square_payments).toBeUndefined();
  expect(names(ghl)).not.toContain('ad_daily');
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  const none = await discover();
  expect(none.reports).toEqual({});
  expect(names(none)).toEqual(['clients']);
});

test('speed_to_lead discovery separates any outbound activity from the staff proxy and follows report and GHL access', async () => {
  const text = String((await discover()).reports.speed_to_lead);
  for (const part of ['UTC creation day','explicit from/to','any synced outbound activity, automation included',
    'staff timing proxy: outbound source app with a masked staff user, never proof a person sent it','human.contacted counts contacts, never employees or messages',
    'exclusions and UTC search bounds without guaranteeing coverage','No eligible contacts means performance is unavailable',
    'no outgoing activity observed in that window, with sync unknown','Cannot show receipt, reading or a booking effect'])
    expect(text).toContain(part);
  expect(text).not.toMatch(/record_list|query_data|messages view/);
  await f.setup("update app.source_connection set enabled=false where platform='meta'");
  expect((await discover()).reports.speed_to_lead).toBe(text);
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  expect((await discover()).reports.speed_to_lead).toBeUndefined();
  await f.setup(`update app.source_connection set enabled=true;
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'analyst','{report}')`);
  expect(JSON.stringify(await discover())).not.toContain('speed_to_lead');
});
