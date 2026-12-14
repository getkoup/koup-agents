import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { AGENT_TOOLS } from '@koup-agents/db/seed-data';
import { z } from 'zod/v4';
import { callFn } from '../src/db';
import { TOOL_SPECS } from '../src/schemas';
import { toToolError } from '../src/errors';
import { runTool, serialize } from '../src/tools';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
// Tools W3 gave the coordinator (Mira as orchestrator, migration 0024).
const W3_TOOLS = ['report', 'describe_data', 'query_data', 'ask_specialist'];
/** A denied call aborts the test's transaction; this checks it inside a savepoint so the test can go on. */
async function refused(call: () => Promise<unknown>, error: RegExp) {
  await f.db.exec('savepoint refused');
  try { await expect(call()).rejects.toThrow(error); } finally { await f.db.exec('rollback to savepoint refused'); }
}
const tools = async (): Promise<string[]> => (await callFn(f.tx, 'my_tools', {})).tools;
const check = (tool = 'booking_counts', client_id = client) => callFn(f.tx, 'check_tool', { tool, client_id });

beforeAll(async () => {
  f = await reportFixture();
  // Simulate an upgrade. This workspace already has a coordinator and an
  // ask-only Analyst with custom tool restrictions before 0011 and 0024 run.
  const added = ['booking_counts', ...W3_TOOLS];
  const previous = AGENT_TOOLS.mother.filter(tool => !added.includes(tool));
  await f.setup(`
    insert into app.agent(id,name,kind,access_group,description,sort) values
      ('mother','Mira','ai','front','Coordinator',2), ('account_analyst','Analyst','ai','analyst','Analyst',3);
    insert into app.agent_tool select 'mother', unnest('{${previous.join(',')}}'::text[]);
    insert into app.agent_tool values ('account_analyst','report'), ('account_analyst','query_data');
    insert into app.specialist_access(user_id,agent_id,disabled_tools)
      values (md5('user')::uuid,'account_analyst','{query_data}');
    update app.card set agent_id='mother';
    update app.run set agent_id='mother';
    update app.run_token set agent_id='mother';
    insert into src.agency_integration_mapping(id,client_id,provider) values
      (md5('second location')::uuid,'${client}','ghl'), (md5('outside')::uuid,'${other}','ghl')
  `);
  for (const name of ['0011_mother_booking_counts', '0024_mother_orchestrator']) {
    const migration = await Bun.file(new URL(`../../db/migrations/${name}.sql`, import.meta.url)).text();
    await f.setup(migration);
    await f.setup(migration);
  }
}, 20_000);
afterAll(async () => { await f?.db.close(); });
beforeEach(async () => { await f.db.exec('begin'); });
afterEach(async () => { await f.db.exec('rollback'); });

test('upgraded and seeded coordinators offer the same narrow read when flexible queries are disabled', async () => {
  // Mira's data tools follow the person's Analyst grants: this Analyst has no describe_data and query_data is
  // disabled for the person, so Mira offers neither.
  expect(await tools()).toEqual(AGENT_TOOLS.mother.filter(t => t !== 'describe_data' && t !== 'query_data').sort());
  expect(await tools()).toContain('booking_counts');
  await refused(() => check('query_data'), /ACCESS_DENIED/);
  expect(await check()).toEqual({ ok:true });
  await f.setup("update app.card set agent_id='account_analyst'; update app.run_token set agent_id='account_analyst'; update app.run set agent_id='account_analyst'");
  expect(await tools()).toEqual(['report']);
  await expect(check('query_data')).rejects.toThrow(/ACCESS_DENIED/);
});

test.each(['report','query_data','describe_data'] as const)('a stray %s grant cannot expand Mother’s powers beyond the Analyst', async tool => {
  // Without the person's Analyst grant for the same tool, Mother's own row grants nothing.
  await f.setup(`delete from app.agent_tool where agent_id='account_analyst' and tool='${tool}'`);
  expect(await tools()).not.toContain(tool);
  await refused(() => runTool(f.tx, tool, { client_id:client, name:'booking_counts' }), /ACCESS_DENIED/);
  // With it, removing Mother's own row still switches the tool off.
  await f.setup(`insert into app.agent_tool values ('account_analyst','${tool}');
    update app.specialist_access set disabled_tools='{}' where agent_id='account_analyst';
    delete from app.agent_tool where agent_id='mother' and tool='${tool}'`);
  expect(await tools()).not.toContain(tool);
  await expect(runTool(f.tx, tool, { client_id:client, name:'booking_counts' })).rejects.toThrow(/ACCESS_DENIED/);
});

test.each([
  ['removed Analyst group', "update app.user_agent_access set level=0 where access_group='analyst'"],
  ['disabled Analyst', "update app.agent set enabled=false where id='account_analyst'"],
  ['disabled Analyst report', "update app.specialist_access set disabled_tools='{report}' where agent_id='account_analyst'"],
  ['removed Analyst report', "delete from app.agent_tool where agent_id='account_analyst' and tool='report'"],
])('Mother’s report follows the Analyst grant after %s', async (_, sql) => {
  expect(await tools()).toContain('report');
  await f.setup(sql);
  expect(await tools()).not.toContain('report');
  await expect(runTool(f.tx, 'report', { client_id:client, name:'booking_counts' })).rejects.toThrow(/ACCESS_DENIED/);
});

// Invariant 5 (build plan 3.5): the same call under the same grants gives the same result for Mother and the Analyst,
// and both are refused for a client the person has no grant for.
test('a report for Mother equals the same report for the Analyst, and both are denied without a client grant', async () => {
  await f.setup(`
    insert into src.agency_ghl_appointment (id,integration_mapping_id,status,provider_created_at,deleted)
    values (md5('kept')::uuid,md5('ghl')::uuid,'new','2025-03-09 21:00Z',false),
           (md5('cancelled')::uuid,md5('ghl')::uuid,'cancelled','2025-03-10 03:30Z',false)`);
  const input = TOOL_SPECS.report.schema.parse({ client_id:client, name:'booking_counts', from:'2025-03-09', to:'2025-03-09' });
  const read = async (agent: string) => {
    await f.setup(`update app.card set agent_id='${agent}'; update app.run set agent_id='${agent}'; update app.run_token set agent_id='${agent}'`);
    return {
      // checkedAt is the wall-clock time of each read; everything else must match.
      ok: JSON.parse(serialize(await runTool(f.tx, 'report', input)), (k, v) => (k === 'checkedAt' ? undefined : v)),
      denied: await f.db.exec('savepoint refused').then(() => runTool(f.tx, 'report', { ...input, client_id:other }))
        .then(() => null, e => toToolError(e).code).finally(() => f.db.exec('rollback to savepoint refused')),
    };
  };
  const mother = await read('mother');
  const analyst = await read('account_analyst');
  expect(mother.ok).toMatchObject({ totals:{ created:2, cancelled:1 } });
  expect(mother).toEqual(analyst);
  expect(mother.denied).toBe('NOT_FOUND');
  // No client grant at all: refused for both.
  await f.setup(`delete from app.user_client_access where client_id='${client}'`);
  for (const agent of ['mother', 'account_analyst']) {
    await f.setup(`update app.card set agent_id='${agent}'; update app.run set agent_id='${agent}'; update app.run_token set agent_id='${agent}'`);
    await refused(() => runTool(f.tx, 'report', input), /NOT_FOUND/);
  }
});

test.each([
  ['removed Analyst group', "update app.user_agent_access set level=0 where access_group='analyst'"],
  ['specialist override', "update app.specialist_access set level=0 where agent_id='account_analyst'"],
  ['disabled Analyst', "update app.agent set enabled=false where id='account_analyst'"],
  ['disabled report', "update app.specialist_access set disabled_tools='{report}' where agent_id='account_analyst'"],
  ['disabled coordinator tool', "insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'mother','{booking_counts}')"],
  ['removed report', "delete from app.agent_tool where agent_id='account_analyst' and tool='report'"],
  ['removed coordinator tool', "delete from app.agent_tool where agent_id='mother' and tool='booking_counts'"],
  ['different person with the same client', `
    insert into app.app_user(id,handle,display_name,role) values (md5('second')::uuid,'second','Second','creative_lead');
    insert into app.user_client_access values (md5('second')::uuid,'${client}');
    update app.card set acting_user_id=md5('second')::uuid;
    update app.run_token set user_id=md5('second')::uuid`],
  ['different agent with an accidental grant', `
    insert into app.agent_tool values ('analyst','booking_counts');
    update app.card set agent_id='analyst'; update app.run set agent_id='analyst'; update app.run_token set agent_id='analyst'`],
])('listing and invocation recheck access after %s', async (_, sql) => {
  expect(await tools()).toContain('booking_counts');
  await f.setup(sql);
  expect(await tools()).not.toContain('booking_counts');
  await expect(runTool(f.tx, 'booking_counts', { client_id:client })).rejects.toThrow(/ACCESS_DENIED/);
});

test.each([
  ['revoked token', 'update app.run_token set revoked_at=now()', /TOKEN_INVALID/],
  ['inactive person', "update app.app_user set active=false where handle='tester'", /TOKEN_INVALID/],
  ['removed client', `delete from app.user_client_access where client_id='${client}'`, /NOT_FOUND/],
  ['narrower token', `update app.run_token set client_scope=array['${other}'::uuid]`, /NOT_FOUND/],
  ['narrower card', `update app.card set client_scope=array['${other}'::uuid]`, /NOT_FOUND/],
  ['different selected client', `update app.card set client_id='${other}'`, /NOT_FOUND/],
  ['daily work', "update app.card set kind='ticket', origin='daily'", /NOT_FOUND/],
  ['disabled GHL', "update app.source_connection set enabled=false where platform='ghl'", /NOT_FOUND: Complete GHL/],
  ['one disabled location', "insert into app.source_account_access values (md5('ghl')::uuid,false,md5('user')::uuid)", /NOT_FOUND: Complete GHL/],
] as const)('a previously authorized read fails after %s', async (_, sql, error) => {
  expect(await check()).toEqual({ ok:true });
  await f.setup(sql);
  await expect(runTool(f.tx, 'booking_counts', { client_id:client })).rejects.toThrow(error);
});

test('the coordinator can request only one named calculation, without routing or a query grant', async () => {
  // Run the actual scoped reader across a local midnight. The later record
  // belongs to the next UTC day but the same New York booking cohort.
  await f.setup(`
    insert into src.agency_ghl_appointment (id,integration_mapping_id,status,provider_created_at,deleted)
    values (md5('kept')::uuid,md5('ghl')::uuid,'new','2025-03-09 21:00Z',false),
           (md5('cancelled')::uuid,md5('ghl')::uuid,'cancelled','2025-03-10 03:30Z',false),
           (md5('next')::uuid,md5('ghl')::uuid,'new','2025-03-10 04:00Z',false)
  `);
  const input = {client_id:client,from:'2025-03-09',timezone:'America/New_York'};
  expect(await runTool(f.tx, 'booking_counts', input)).toMatchObject({
    name:'booking_counts', from:input.from, to:input.from, timezone:input.timezone,
    totals:{ created:2, cancelled:1, remaining:1, deleted:0 }, coverage:{status:'unverified'},
  });
  expect(await runTool(f.tx, 'booking_counts', {client_id:client})).toMatchObject({name:'booking_counts'});
  expect(await runTool(f.tx,'read_board',{ client_id:client })).toEqual({ cards:[] });
  await expect(runTool(f.tx,'booking_counts',{ client_id:other })).rejects.toThrow(/NOT_FOUND/);
});

// Integration: Mira asks the Analyst with ask_specialist (delegation.test.ts in apps/runtime covers the ask, its
// card scope and ask-only access). route_to_agent is closed to her, even with a stray grant, and 0025 moves an
// upgraded workspace (the grant row and a person's "routing off" switch) to ask_specialist.
test('Mira cannot route_to_agent even with a stray grant, and 0025 carries an upgraded workspace to ask_specialist', async () => {
  const route = { agent_id:'account_analyst', client_id:client, question:'Why did bookings fall last week?', intent:'ask' };
  await f.setup(`insert into app.agent_tool values ('mother','route_to_agent') on conflict do nothing;
    insert into app.specialist_access(user_id,agent_id,disabled_tools) values (md5('user')::uuid,'mother','{route_to_agent,booking_counts}')
    on conflict (user_id,agent_id) do update set disabled_tools=excluded.disabled_tools`);
  expect(await tools()).not.toContain('route_to_agent');
  await refused(() => runTool(f.tx,'route_to_agent',route), /ACCESS_DENIED/);
  await refused(() => check('route_to_agent'), /ACCESS_DENIED/);
  expect(await runTool(f.tx,'read_board',{ client_id:client })).toEqual({ cards:[] });

  const migration = await Bun.file(new URL('../../db/migrations/0025_intelligence_integration.sql', import.meta.url)).text();
  await f.setup(migration);
  await f.setup(migration);
  await f.db.exec('set session authorization postgres');
  const [state] = await f.db.query<{ grant: boolean; disabled: string[]; analyst: string[] }>(`select
    exists(select from app.agent_tool where agent_id='mother' and tool='route_to_agent') as grant,
    (select disabled_tools from app.specialist_access where user_id=md5('user')::uuid and agent_id='mother') as disabled,
    array(select tool from app.agent_tool where agent_id='account_analyst' and tool in
      ('conversation_history','search_knowledge','get_knowledge','list_rules') order by tool) as analyst`).then(r => r.rows)
    .finally(() => f.db.exec('set session authorization koup_ai_runtime'));
  expect(state).toEqual({ grant:false, disabled:['ask_specialist','booking_counts'], analyst:['conversation_history','get_knowledge','list_rules','search_knowledge'] });
  // The person's switch now turns off Mira's asking, as it turned off her routing.
  expect(await tools()).not.toContain('ask_specialist');
});

test('MCP advertises only the narrow inputs and dispatch rejects substituted reports, filters and identities', async () => {
  const schema = TOOL_SPECS.booking_counts.schema;
  const json = z.toJSONSchema(schema, { io:'input' });
  expect(Object.keys(json.properties ?? {}).sort()).toEqual(['client_id','from','timezone','to']);
  expect(json.additionalProperties).toBe(false);
  for (const invalid of [
    { compare:'previous_period' }, { compare:{from:'2025-03-08',to:'2025-03-08'} },
    { name:'record_list', entity:'contact' }, { name:'booking_counts' }, { view:'appointments' },
    { statuses:['confirmed'] }, { update_of:7 }, { user_id:other }, { client_id:undefined },
    { client_id:'First' }, { from:'yesterday' }, { timezone:'+05:00' }, { timezone:'Bad/Zone' },
  ]) {
    const input = { client_id:client, ...invalid };
    expect(schema.safeParse(input).success).toBe(false);
    await expect(runTool(f.tx, 'booking_counts', input)).rejects.toMatchObject({ code:'INVALID' });
  }
});
