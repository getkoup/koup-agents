import { PGlite } from '@electric-sql/pglite';
import { expandSql } from '@koup-agents/db/expand-sql';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Tx } from '../src/db';

// Isolated PostgreSQL. No app connection or env. Only the FDW transport is replaced
// with local tables. Use the actual grants, run-token checks and scoped views.
export const client = '10000000-0000-4000-8000-000000000001';
export const other = '10000000-0000-4000-8000-000000000002';

export async function reportFixture() {
  const db = new PGlite();
  await db.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
    grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
  for (const folder of ['migrations', 'repeatable']) {
    const dir = resolve(import.meta.dir, '../../db', folder);
    for (const file of readdirSync(dir).filter(name => name.endsWith('.sql')).sort()) {
      const sql = expandSql(readFileSync(resolve(dir,file),'utf8'))
        .replace(/create foreign table/gi, 'create table')
        .replace(/server koup_copy options \([^;]+\)/gi, '');
      await db.exec(sql);
    }
  }
  await db.exec(`
    insert into src.client(id,status) values ('${client}','active'), ('${other}','active');
    insert into app.client_roster(ordinal,client_id,name,currency) values (1,'${client}','First','USD'),(2,'${other}','Second','USD');
    insert into app.app_user(id,handle,display_name,role) values (md5('user')::uuid,'tester','Test','account_manager');
    insert into app.user_client_access select md5('user')::uuid,client_id from app.client_roster;
    insert into app.user_agent_access values (md5('user')::uuid,'analyst',1);
    insert into app.agent(id,name,kind,access_group,description,sort) values ('analyst','Test','ai','analyst','Test',1);
    insert into app.agent_tool values ('analyst','report'),('analyst','describe_data'),('analyst','query_data');
    insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_scope)
      values (md5('card')::uuid,'question','analyst','Test','user',md5('user')::uuid,array['${client}'::uuid]);
    insert into app.run(id,card_id,agent_id,hermes_profile,model) values (md5('run')::uuid,md5('card')::uuid,'analyst','test','test');
    select set_config('app.run_token',gen_random_uuid()::text,false);
    insert into app.run_token(token_hash,run_id,card_id,agent_id,user_id,client_scope,expires_at)
      select sha256(convert_to(current_setting('app.run_token'),'UTF8')),md5('run')::uuid,id,agent_id,acting_user_id,client_scope,
        now()+interval '5 minutes' from app.card;
    insert into app.setting(key,value) values ('data_as_of','"2025-03-09"');
    insert into src.agency_setting(id,reporting_timezone) values (2,'UTC'),(1,'America/New_York');
    insert into src.agency_source_account(id,client_id,platform,status,data_provider,connector,last_synced_at)
      values (md5('meta')::uuid,'${client}','facebook','active','windsor','facebook','2025-03-11'),
             (md5('other')::uuid,'${other}','facebook','active','windsor','facebook','2025-03-11');
    insert into src.agency_integration_mapping(id,client_id,provider) values (md5('ghl')::uuid,'${client}','ghl');
    reset role; set session authorization koup_ai_runtime;
  `);
  const unsafe = async (sql: string, params: unknown[]) => (await db.query(sql,params)).rows;
  // postgres.js composes nested tagged SQL (e.g. the booking detail ownership
  // predicate). Bind each ordinary value only when the outer statement runs.
  class Fragment {
    constructor(readonly parts: TemplateStringsArray, readonly values: unknown[]) {}
    bind(params: unknown[]): string {
      return this.values.reduce<string>((sql,value,i) =>
        sql + (value instanceof Fragment ? value.bind(params) : '$' + params.push(value)) + this.parts[i+1], this.parts[0]);
    }
    then(resolve: (rows: unknown[]) => void, reject: (error: unknown) => void) {
      const params:unknown[] = [];
      return unsafe(this.bind(params),params).then(resolve,reject);
    }
  }
  const tag = (parts: TemplateStringsArray, ...args: unknown[]) => new Fragment(parts,args);
  const tx = Object.assign(tag,{unsafe}) as unknown as Tx;
  const setup = (sql: string) => db.exec('set session authorization postgres; '+sql+'; set session authorization koup_ai_runtime;');
  return { db, tx, setup };
}
