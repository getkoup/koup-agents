// Migration fidelity for 0021_migrate_rules (W5), on in-process PGlite only.
// Legacy reporting, workflow and calculation history of every shape is written
// on the schema as it stood before 0021; after 0021 the effective business
// rules must give each client exactly what the legacy resolution gave it.
// (It lives here rather than in packages/db because PGlite is a runtime and
// mcp dev dependency only.)
import { beforeAll, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';

const dir = resolve(import.meta.dir, '../../../packages/db/migrations');
const pg = new PGlite();
const rows = async <T = Record<string, any>>(sql: string, params: unknown[] = []) => (await pg.query<T>(sql, params)).rows;
const exec = (file: string) => pg.exec(expandSql(readFileSync(resolve(dir, file), 'utf8'))
  .replace(/create foreign table/gi, 'create table').replace(/server koup_copy options \([^;]+\)/gi, ''));

const A = '20000000-0000-4000-8000-00000000000a', B = '20000000-0000-4000-8000-00000000000b';
const C = '20000000-0000-4000-8000-00000000000c', D = '20000000-0000-4000-8000-00000000000d';
const CLIENTS = [null, A, B, C, D];
const owner = '20000000-0000-4000-8000-000000000001', member = '20000000-0000-4000-8000-000000000002';

type Reporting = { order: string; includeCollections: boolean; separateDm: boolean };
type Row<R> = { client: string | null; version: number; rule: R | null; restored?: number };
const rep = (order: string, includeCollections: boolean, separateDm: boolean): Reporting => ({ order, includeCollections, separateDm });
const REPORTING: Row<Reporting>[] = [
  { client: null, version: 1, rule: rep('collections_first', true, false) },
  { client: null, version: 2, rule: rep('booking_value_first', true, true) },
  { client: A, version: 1, rule: rep('as_asked', false, false) },            // switches every agency choice off
  { client: B, version: 1, rule: rep('collections_first', true, true) },
  { client: B, version: 2, rule: null, restored: 0 },                        // reset: inherits again
  { client: C, version: 1, rule: rep('collections_first', true, false) },
  { client: C, version: 2, rule: rep('as_asked', true, false) },
  { client: C, version: 3, rule: rep('collections_first', true, false), restored: 1 },
];
type Workflow = Row<string> & { phrase: string };
const WORKFLOWS: Workflow[] = [
  { client: null, phrase: 'do daily analysis', version: 1, rule: '1. Old steps.' },
  { client: null, phrase: 'do daily analysis', version: 2, rule: '1. Agency steps.\n2. Then this.' },
  { client: null, phrase: 'weekly wrap', version: 1, rule: '1. Wrap up.' },
  { client: null, phrase: 'weekly wrap', version: 2, rule: null },            // removed
  { client: A, phrase: 'do daily analysis', version: 1, rule: '1. Client A steps.' },
  { client: B, phrase: 'do daily analysis', version: 1, rule: '1. Client B steps.' },
  { client: B, phrase: 'do daily analysis', version: 2, rule: null },         // inherits again
  { client: A, phrase: 'résumé du jour', version: 1, rule: '1. Non-ASCII phrase.' },
  { client: C, phrase: 'go', version: 1, rule: '1. Short phrase.' },
];
type Calc = Row<Record<string, unknown>> & { name: string };
const cpb = (statuses: string[]) => ({ metric: 'cost_per_booking', statuses });
const CALCS: Calc[] = [
  { client: null, name: 'cost per booking', version: 1, rule: cpb(['confirmed']) },
  { client: null, name: 'cost per booking', version: 2, rule: cpb(['confirmed', 'showed']) },
  { client: A, name: 'cost per booking', version: 1, rule: cpb(['showed']) },
  { client: A, name: 'cost per booking', version: 2, rule: null },
  { client: A, name: 'cost per booking', version: 3, rule: cpb(['showed']), restored: 1 },
  { client: B, name: 'cost per booking', version: 1, rule: cpb(['showed']) },
  { client: B, name: 'cost per booking', version: 2, rule: null },            // inherits again
  { client: null, name: 'gone', version: 1, rule: cpb(['confirmed']) },
  { client: null, name: 'gone', version: 2, rule: null },                     // removed for the agency
  { client: A, name: 'gone', version: 1, rule: cpb(['confirmed']) },          // client keeps its own
  { client: null, name: 'decided one', version: 1, rule: cpb(['showed']) },   // an accepted suggestion
];

const head = <R, T extends Row<R>>(list: T[], same: (a: T, b: T) => boolean, row: T) =>
  list.filter(r => same(r, row)).reduce((a, b) => (b.version > a.version ? b : a));
/** Legacy resolution: the client head wins unless it is null; then the agency head. */
function legacy<R, T extends Row<R>>(list: T[], client: string | null, key: (r: T) => string) {
  const out = new Map<string, T>();
  // Agency heads first; a client's non-null heads then override them.
  for (const scope of [null, client]) {
    for (const r of list.filter(r => r.client === scope)) {
      const h = head(list, (a, b) => a.client === b.client && key(a) === key(b), r);
      if (h.rule === null) continue; // removed (agency) or inherit (client)
      out.set(key(h), h);
    }
    if (client === null) break;
  }
  return out;
}

let before: { proposals: Record<string, any>[] };

beforeAll(async () => {
  await pg.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
    grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && f < '0020').sort()) await exec(file);
  await pg.exec(`
    insert into app.client_roster(ordinal,client_id,name) values (1,'${A}','A'),(2,'${B}','B'),(3,'${C}','C'),(4,'${D}','D');
    insert into app.app_user(id,handle,display_name,role,can_kill_switch) values
      ('${owner}','owner','Owner','owner',true),('${member}','member','Member','account_manager',false);
    insert into app.agent(id,name,kind,access_group,description,sort) values
      ('mother','Mira','ai',null,'Mira',1),('account_analyst','Analyst','ai','analyst','Analyst',2);`);
  for (const r of REPORTING) await pg.query(`insert into app.reporting_rule_revision(client_id,version,rule,restored_version,author_id)
    values ($1,$2,$3,$4,$5)`, [r.client, r.version, r.rule && JSON.stringify(r.rule), r.restored ?? null, owner]);
  for (const r of WORKFLOWS) await pg.query(`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,author_id)
    values ($1,$2,$3,$4,$5)`, [r.client, r.phrase, r.version, r.rule, owner]);
  for (const r of CALCS) await pg.query(`insert into app.calculation_revision(client_id,name,version,rule,restored_version,author_id)
    values ($1,$2,$3,$4,$5,$6)`, [r.client, r.name, r.version, r.rule && JSON.stringify(r.rule), r.restored ?? null, owner]);
  // Two undecided suggestions, one accepted and one declined.
  const proposals = await rows(`insert into app.calculation_proposal(client_id,name,rule,author_id) values
    (null,'cost per booking','${JSON.stringify(cpb(['showed']))}','${member}'),
    ('${B}','web cpl','{"metric":"cost_per_lead","sources":["website"]}','${member}'),
    (null,'decided one','${JSON.stringify(cpb(['showed']))}','${member}'),
    (null,'declined one','${JSON.stringify(cpb(['showed']))}','${member}')
    returning id, name`);
  await pg.exec(`insert into app.calculation_decision(proposal_id,decision,version,decided_by)
    select id, case name when 'decided one' then 'accepted' else 'declined' end,
      case name when 'decided one' then 1 end, '${owner}'
    from app.calculation_proposal where name in ('decided one','declined one');`);
  before = { proposals };
  await exec('0021_migrate_rules.sql');
}, 60_000);

const effective = (client: string | null, kind: string) =>
  rows(`select * from app_private.effective_rules($1::uuid) where kind=$2 order by rule_key`, [client, kind]);

test('each migrated scope and key has one revision, keyed and versioned as designed', async () => {
  expect(await rows(`select rule_key, client_id from app.business_rule_revision group by 1,2 having count(*) > 1`)).toEqual([]);
  const calcs = await rows(`select rule_key, client_id, version, title, params, status from app.business_rule_revision
    where kind='calculation' order by rule_key, client_id nulls first`);
  // Versions are preserved, so a pinned name, source and version still resolve.
  expect(calcs).toEqual([
    { rule_key: 'calc.cost_per_booking', client_id: null, version: 2, title: 'cost per booking', params: cpb(['confirmed', 'showed']), status: 'active' },
    { rule_key: 'calc.cost_per_booking', client_id: A, version: 3, title: 'cost per booking', params: cpb(['showed']), status: 'active' },
    { rule_key: 'calc.decided_one', client_id: null, version: 1, title: 'decided one', params: cpb(['showed']), status: 'active' },
    { rule_key: 'calc.gone', client_id: A, version: 1, title: 'gone', params: cpb(['confirmed']), status: 'active' },
  ]);
  const flows = await rows(`select rule_key, title from app.business_rule_revision where kind='workflow' order by rule_key`);
  expect(flows.map(f => f.rule_key)).toContain('workflow.do_daily_analysis');
  for (const f of flows) expect(f.rule_key).toMatch(/^workflow\.[a-z0-9_.-]+$/);
  expect(flows.find(f => f.title === '“go”')).toBeDefined();
  expect(new Set(flows.map(f => f.rule_key)).size).toBe(3); // agency daily, A résumé, C go (A/B daily share the agency key)
  expect(await rows(`select count(*)::int as n from app.business_rule_revision where migrated_from->>'table'='chat_workflow_revision'`))
    .toEqual([{ n: 4 }]);
});

test('every client resolves exactly the legacy reporting choices', async () => {
  for (const client of CLIENTS) {
    const choice = legacy(REPORTING, client, () => 'reporting').get('reporting')?.rule ?? null;
    const got = (await effective(client, 'answer')).filter(r => r.rule_key.startsWith('reporting.'));
    const expected = choice ? [
      ...(choice.includeCollections ? ['reporting.include_collections'] : []),
      ...(choice.order !== 'as_asked' ? ['reporting.order'] : []),
      ...(choice.separateDm ? ['reporting.separate_dm'] : []),
    ] : [];
    expect([client, got.map(r => r.rule_key)]).toEqual([client, expected]);
    for (const r of got) expect(r.params).toEqual(choice);
    const order = got.find(r => r.rule_key === 'reporting.order');
    if (order) expect(order.instruction).toContain(choice!.order === 'collections_first' ? 'collections' : 'booking value');
  }
});

test('every client resolves exactly the legacy workflows and calculations', async () => {
  for (const client of CLIENTS) {
    const flows = legacy(WORKFLOWS, client, r => r.phrase);
    const got = await effective(client, 'workflow');
    const keyed = new Map<string, string>();
    for (const [phrase, r] of flows) {
      const [{ key }] = await rows<{ key: string }>(`select app_private.workflow_rule_key($1) as key`, [phrase]);
      keyed.set(key, r.rule!);
    }
    expect([client, Object.fromEntries(got.map(r => [r.rule_key, r.instruction]))]).toEqual([client, Object.fromEntries(keyed)]);

    const calcs = legacy(CALCS, client, r => r.name);
    const gotCalcs = await effective(client, 'calculation');
    expect([client, gotCalcs.map(r => ({ name: r.title, source: r.client_id ? 'client' : 'agency', version: r.version, rule: r.params }))])
      .toEqual([client, [...calcs.values()].sort((a, b) => a.name.localeCompare(b.name))
        .map(r => ({ name: r.name, source: r.client ? 'client' : 'agency', version: r.version, rule: r.rule }))]);
  }
});

test('undecided suggestions become pending rule proposals; decided ones do not', async () => {
  const proposals = await rows(`select target, action, target_key, client_id, base_version, payload, status,
    proposed_by_agent_id, proposed_for_user_id from app.learning_proposal order by target_key`);
  const id = (name: string) => before.proposals.find(p => p.name === name)!.id;
  expect(proposals).toEqual([
    { target: 'rule', action: 'update', target_key: 'calc.cost_per_booking', client_id: null, base_version: 2, status: 'pending',
      proposed_by_agent_id: 'account_analyst', proposed_for_user_id: member,
      payload: { kind: 'calculation', title: 'cost per booking', applies_when: 'Only when the user names "cost per booking"',
        params: cpb(['showed']), migrated_from: { table: 'calculation_proposal', id: id('cost per booking') } } },
    { target: 'rule', action: 'create', target_key: 'calc.web_cpl', client_id: B, base_version: null, status: 'pending',
      proposed_by_agent_id: 'account_analyst', proposed_for_user_id: member,
      payload: { kind: 'calculation', title: 'web cpl', applies_when: 'Only when the user names "web cpl"',
        params: { metric: 'cost_per_lead', sources: ['website'] }, migrated_from: { table: 'calculation_proposal', id: id('web cpl') } } },
  ]);
});

test('agency defaults are seeded once, and the new constraints hold', async () => {
  const seeded = await rows(`select rule_key, kind, status, migrated_from from app.business_rule_revision
    where migrated_from ? 'seed' order by rule_key`);
  expect(seeded.map(s => s.rule_key)).toEqual(['answer.breakdown_columns', 'daily.marketing_thresholds', 'daily.sales_thresholds']);
  await expect(pg.query(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,instruction)
    values ('calc.not_a_calc',1,'answer','Wrong prefix','When testing','x')`)).rejects.toThrow(/calc_prefix/);
  await expect(pg.query(`insert into app.business_rule_revision(rule_key,version,kind,title,applies_when,params)
    values ('calc.other_key',1,'calculation','cost per booking','When testing',$1)`, [JSON.stringify(cpb(['showed']))]))
    .rejects.toThrow(/calculation_name/);
  // The legacy tables stay in place, untouched, for rollback.
  expect(await rows(`select count(*)::int as n from app.calculation_revision`)).toEqual([{ n: CALCS.length }]);
});
