import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { AGENT_TOOLS } from '@koup-agents/db/seed-data';
import { callFn } from '../src/db';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
const tools = async (): Promise<string[]> => (await callFn(f.tx, 'my_tools', {})).tools;
const check = (tool = 'booking_counts', client_id = client) => callFn(f.tx, 'check_tool', { tool, client_id });

beforeAll(async () => {
  f = await reportFixture();
  // Simulate an upgrade. This workspace already has a coordinator and an
  // ask-only Analyst with custom tool restrictions before 0011 runs.
  const previous = AGENT_TOOLS.mother.filter(tool => tool !== 'booking_counts');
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
  const migration = await Bun.file(new URL('../../db/migrations/0011_mother_booking_counts.sql', import.meta.url)).text();
  await f.setup(migration);
  await f.setup(migration);
}, 20_000);
afterAll(async () => { await f?.db.close(); });
beforeEach(async () => { await f.db.exec('begin'); });
afterEach(async () => { await f.db.exec('rollback'); });

test('upgraded and seeded coordinators offer the same narrow read when flexible queries are disabled', async () => {
  expect(await tools()).toEqual([...AGENT_TOOLS.mother].sort());
  expect(await tools()).toContain('booking_counts');
  expect(await check()).toEqual({ ok:true });
  await f.setup("update app.card set agent_id='account_analyst'; update app.run_token set agent_id='account_analyst'; update app.run set agent_id='account_analyst'");
  expect(await tools()).toEqual(['report']);
  await expect(check('query_data')).rejects.toThrow(/ACCESS_DENIED/);
});

test.each(['report','query_data','describe_data'])('a stray %s grant cannot expand Mother’s powers', async tool => {
  await f.setup(`insert into app.agent_tool values ('mother','${tool}')`);
  expect(await tools()).not.toContain(tool);
  await expect(check(tool)).rejects.toThrow(/ACCESS_DENIED/);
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
  await expect(check()).rejects.toThrow(/ACCESS_DENIED/);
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
  await expect(check()).rejects.toThrow(error);
});
