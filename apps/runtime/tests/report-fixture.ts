import { afterAll, beforeAll } from 'bun:test';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { Q, Sql } from '../src/db';

export function reportFixture() {
  // In-memory PostgreSQL only. Use the actual schema, grants and visibility functions.
  const pg = new PGlite();
  const query = (connection: PGlite | Transaction) => (async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const sql = strings.reduce((text, part, i) => text + '$' + i + part);
    return (await connection.query(sql, args)).rows;
  }) as unknown as Q;
  const q = Object.assign(query(pg), {
    begin: (fn:(tx:Q) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
  }) as unknown as Sql;
  const user = crypto.randomUUID(), other = crypto.randomUUID(), client = crypto.randomUUID();
  const chat = crypto.randomUUID(), different = crypto.randomUUID(), second = crypto.randomUUID();

  beforeAll(async () => {
    for (const path of ['migrations/0001_init','migrations/0002_personal','migrations/0003_studio',
      'migrations/0004_briefs','migrations/0005_connections','migrations/0008_artifacts','migrations/0010_optional_sources',
      'migrations/0014_private_preferences','migrations/0015_artifact_pins','migrations/0016_reporting_rules','migrations/0017_chat_workflows',
      'migrations/0018_calculation_rules','migrations/0019_intelligence_schema','migrations/0020_seed_prompts','migrations/0021_migrate_rules','migrations/0023_backfill_evidence','repeatable/15_permissions','repeatable/20_private']) {
      await pg.exec(await Bun.file(new URL('../../../packages/db/' + path + '.sql', import.meta.url)).text());
    }
    await pg.exec(`create role koup_agents_api; create role koup_ai_runtime;
      create table src.client(id uuid,status text);
      create table src.agent_client_settings(client_id uuid,hidden boolean);
      create table src.agency_source_account(id uuid,client_id uuid,platform text,external_account_name text,status text);
      create table src.agency_integration_mapping(id uuid,client_id uuid,provider text,external_location_id text);`);
    await pg.exec(await Bun.file(new URL('../../../packages/db/repeatable/25_connections.sql', import.meta.url)).text());
    // Use the real access predicate without installing foreign tables in the test engine.
    const uploads = await Bun.file(new URL('../../../packages/db/repeatable/35_uploads.sql', import.meta.url)).text();
    await pg.exec(uploads.slice(uploads.indexOf('create or replace function app_private.upload_allowed'),
      uploads.indexOf('create or replace function app_private.upload_rows')));
    await pg.exec(await Bun.file(new URL('../../../packages/db/repeatable/36_artifact_access.sql', import.meta.url)).text());
    const square = await Bun.file(new URL('../../../packages/db/repeatable/45_square.sql', import.meta.url)).text();
    // An upgrade already has schema usage before the final grants replay.
    await pg.exec('grant usage on schema app_private to koup_ai_runtime,koup_agents_api;');
    await pg.exec('create table src.agency_client_settings(client_id uuid,hidden boolean);');
    await pg.exec(square.replace(/create foreign table/gi,'create table').replace(/server koup_copy options \([^;]+\)/gi,''));
    const [grants] = await q`select has_function_privilege('koup_agents_api','app_private.square_report_allowed(uuid)','EXECUTE') as api,
      has_function_privilege('koup_ai_runtime','app_private.square_report_allowed(uuid)','EXECUTE') as ai`;
    if (!grants?.api || grants.ai) throw Error('Square permission helper must be API-only before repeatable 90');
    await q`insert into src.agency_square_connection values (md5('seller')::uuid,'production','active')`;
    await q`insert into src.agency_square_location(id,client_id,connection_id) values ('sample',${client},md5('seller')::uuid)`;
    // Simulate an upgrade with schema USAGE already in force. Each
    // repeatable commits separately. Neither private helper may be callable
    // by the report role even if the grants replay is interrupted.
    const grantsSql = await Bun.file(new URL('../../../packages/db/repeatable/90_grants.sql', import.meta.url)).text();
    await pg.exec(grantsSql);
    await pg.exec(await Bun.file(new URL('../../../packages/db/repeatable/46_calculations.sql', import.meta.url)).text());
    const [access] = await q`select
      has_function_privilege('koup_ai_runtime','app_private.calculation_effective(uuid)','EXECUTE') as unrestricted,
      has_function_privilege('koup_ai_runtime','app_private.calculation_reference_allowed(uuid,jsonb,timestamptz)','EXECUTE') as probe`;
    if (access?.unrestricted || access?.probe) throw Error('Private calculation helpers must be protected before grants replay');
    // Conversation context and evidence (W2): the access-checked reader used by the context pack.
    await pg.exec(await Bun.file(new URL('../../../packages/db/repeatable/53_context.sql', import.meta.url)).text());
    await pg.exec(grantsSql);
    await q`insert into app.app_user(id,handle,display_name,role) values
      (${user},'member','Member','account_manager'),(${other},'other','Other','account_manager')`;
    await q`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Test'),(2,${second},'Second')`;
    await q`insert into src.client values (${client},'active')`;
    await q`insert into src.agent_client_settings values (${client},false)`;
    await q`insert into src.agency_source_account values (gen_random_uuid(),${client},'facebook','Forms','active')`;
    await q`insert into src.agency_integration_mapping values
      (gen_random_uuid(),${client},'ghl','one'),(gen_random_uuid(),${second},'ghl','two')`;
    await q`insert into app.agent(id,name,kind,access_group,description,sort)
      values ('account_analyst','Analyst','ai','analyst','',1),('mother','Coordinator','ai','front','',2),
      ('meta_manager','Meta','ai','meta','',3),('creative_head','Creative','ai','creative','',4)`;
    await q`insert into app.handoff_rule values ('mother','account_analyst')`;
    await q`insert into app.agent_tool values ('account_analyst','report'),('account_analyst','query_data'),
      ('meta_manager','report'),('creative_head','report')`;
    await q`insert into app.user_agent_access values (${user},'analyst',1),(${other},'analyst',1),(${user},'meta',1),(${user},'creative',1)`;
    await q`insert into app.user_client_access values (${user},${client}),(${other},${client}),(${user},${second})`;
    await q`insert into app.conversation(id,user_id,title) values (${chat},${user},'Chat'),(${different},${user},'Another')`;
    await pg.exec('set role koup_agents_api');
  }, 20000);

  afterAll(async () => { await pg.close(); });

  return { pg, q, user, other, client, chat, different, second };
}
