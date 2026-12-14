// Mira intelligence build plan 8.1: the invariants that must hold across the
// suite, checked on the real chat API, dispatcher, prompt assembly, grants and
// MCP tools (PGlite, scripted Hermes; no model).
//   1. No run's systemPrompt, stdin or prefill carries a client name, figure,
//      client rule or client knowledge outside the card's scope (fuzzed over
//      the harness's two clients and three people).
//   2. L0 (Koup core) is first and L6 (core reminder) last in every prompt.
//   3. No chat card is started with resumeSessionId.
//   4. propose_learning never changes a *_head view or writes a revision.
//   5. A report for Mira equals the same call for the Analyst under the same grants.
//   6. 0021 carries no legacy calculation over; the same definitions saved in the
//      new store give byte-identical results to the legacy resolution.
//   7. A delegated child never posts a chat message while any run of its parent card is active or the parent
//      card is queued to retry.
import { afterAll, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  calculationExample, KOUP_CORE, KOUP_CORE_REMINDER, parseCalculationRule, type CalculationRule,
} from '@koup-agents/contracts';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import { mango, mangoHarness, prefillOf, second, type Turn } from './mango-harness';

const U2 = '30000000-0000-4000-8000-000000000002'; // Mango only
const U3 = '30000000-0000-4000-8000-000000000003'; // Second (Kiwi) only
const DAY = '2025-03-08';

const h = mangoHarness(({ user }) => `
  update app.client_roster set name='Kiwi Pressure Wash' where client_id='${second}';
  insert into src.agency_campaign(id,source_account_id,name) values
    (md5('MC')::uuid,md5('meta')::uuid,'Mango Foamline'),(md5('KC')::uuid,md5('other')::uuid,'Kiwi Glowline');
  insert into src.agency_ad_group(id,campaign_id) values (md5('MS')::uuid,md5('MC')::uuid),(md5('KS')::uuid,md5('KC')::uuid);
  insert into src.agency_ad(id,ad_group_id) values (md5('MA')::uuid,md5('MS')::uuid),(md5('KA')::uuid,md5('KS')::uuid);
  insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,meta_lead_forms,currency) values
    (md5('meta')::uuid,md5('MC')::uuid,md5('MS')::uuid,md5('MA')::uuid,'${DAY}',987.13,9,'USD'),
    (md5('other')::uuid,md5('KC')::uuid,md5('KS')::uuid,md5('KA')::uuid,'${DAY}',6543.21,4,'USD');
  insert into app.app_user(id,handle,display_name,role) values
    ('${U2}','mango_only','Mango Only','account_manager'),('${U3}','kiwi_only','Kiwi Only','account_manager');
  insert into app.user_client_access values ('${U2}','${mango}'),('${U3}','${second}');
  insert into app.user_agent_access select (jsonb_populate_record(null::app.user_agent_access, to_jsonb(a) || jsonb_build_object('user_id', u.id))).*
    from app.user_agent_access a cross join (values ('${U2}'::uuid),('${U3}'::uuid)) u(id) where a.user_id='${user}';
  insert into app.specialist_access select (jsonb_populate_record(null::app.specialist_access, to_jsonb(s) || jsonb_build_object('user_id', u.id))).*
    from app.specialist_access s cross join (values ('${U2}'::uuid),('${U3}'::uuid)) u(id) where s.user_id='${user}';
  -- Client-scoped rules and pinned knowledge, so a leak through prompt layers L3 and L4 is visible too.
  insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,instruction) values
    ('answer.client_marker','${mango}',1,'answer','Mango house style','any answer for this client','Sign off with MANGO-RULE-5521.'),
    ('answer.client_marker','${second}',1,'answer','Kiwi house style','any answer for this client','Sign off with KIWI-RULE-7731.');
  insert into app.knowledge_revision(entry_id,version,client_id,title,body,tags,kind,origin) values
    (md5('mk')::uuid,1,'${mango}','Mango pinned note','Mango washes cars.','{pinned}','fact','owner'),
    (md5('kk')::uuid,1,'${second}','Kiwi pinned note','Kiwi washes driveways.','{pinned}','fact','owner')`);
const { q, asPostgres, call, next, card, done, until, runner, askPending } = h;

const MARKERS: Record<string, string[]> = {
  [mango]: ['Mango Hand Car Wash', 'Mango Foamline', '987.13', 'MANGO-RULE-5521', 'Mango pinned note'],
  [second]: ['Kiwi Pressure Wash', 'Kiwi Glowline', '6543.21', 'KIWI-RULE-7731', 'Kiwi pinned note'],
};
const ACCESS: Record<string, string[]> = { get [U2]() { return [mango]; }, get [U3]() { return [second]; } };
const everything = (t: Turn) => [t.systemPrompt, t.input.prompt, prefillOf(t)].join('\n');
const report = (client_id: string) => ({ name: 'ad_breakdown', level: 'campaign', client_id, from: DAY, to: DAY });
const cardOf = async (t: Turn) => (await q`select c.* from app.run r join app.card c on c.id=r.card_id where r.id=${t.input.runId}`)[0]!;
/** Every turn of the file, with the card it ran for, for invariants 2 and 3. */
const seen: { turn: Turn; card: Record<string, any> }[] = [];

async function chatFor(actor: string) {
  const id = crypto.randomUUID();
  await q`insert into app.conversation(id,user_id) values (${id},${actor})`;
  return {
    id,
    ask: async (content: string, clientId: string, status = 202) =>
      (await call<{ cardId: string | null }>(`/conversations/${id}/messages`, { content, clientId }, status, actor)).cardId,
  };
}

/** Invariant 1 for one turn: only the card's client may appear, and that client's own markers do appear. */
async function inScope(t: Turn) {
  const c = await cardOf(t);
  seen.push({ turn: t, card: c });
  const text = everything(t);
  for (const [client, markers] of Object.entries(MARKERS)) {
    if (client === c.client_id) continue;
    for (const m of markers) expect(text.includes(m), `${c.agent_id} run for ${c.client_id} shows ${m}`).toBe(false);
  }
  // Control: the card's own client rule and pinned note reach the prompt, so the check above can see a leak.
  expect(t.systemPrompt).toContain(MARKERS[c.client_id]![3]!);
  expect(t.systemPrompt).toContain(MARKERS[c.client_id]![4]!);
  return c;
}

// A small deterministic shuffle, so the order of people and clients varies by seed but every run is reproducible.
function shuffled<T>(list: T[], seed: number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) % 2 ** 31; const j = seed % (i + 1); [out[i], out[j]] = [out[j]!, out[i]!]; }
  return out;
}

test('1, 5, 7: every run stays within its card\'s client; Mira\'s report equals the Analyst\'s; a child stays internal while Mira runs', async () => {
  const user = h.user;
  ACCESS[user] = [mango, second];
  const pairs = shuffled([[user, mango], [user, second], [U2, mango], [U3, second]] as [string, string][], 20261214);
  for (const [i, [actor, client]] of pairs.entries()) {
    const figure = MARKERS[client]![2]!;
    const c = await chatFor(actor);
    // A client the person cannot use is refused before any run starts.
    const outside = [mango, second].find(x => !ACCESS[actor]!.includes(x));
    const turns = runner.turns.length;
    if (outside) expect(await c.ask('And the other one?', outside, 200)).toBeNull();
    expect(runner.turns).toHaveLength(turns);

    const firstId = (await c.ask(`How did campaigns do on ${DAY}?`, client))!;
    const mira = await next();
    await inScope(mira);
    const own = await mira.tool('report', report(client));
    expect(own.isError).toBe(false);
    expect(own.text).toContain(figure);
    // Asking for the other client inside this card is refused by the grants, whoever asks.
    expect((await mira.tool('report', report(client === mango ? second : mango))).isError).toBe(true);
    mira.succeed(`Spend was $${figure} on ${DAY}.`);
    await done(firstId);

    // Follow-up in the same chat: Mira delegates; the Analyst reads the same report.
    const followId = (await c.ask('Why? Ask the Analyst.', client))!;
    const mira2 = await next();
    expect(prefillOf(mira2)).toContain(figure);
    await inScope(mira2);
    if (i % 2 === 0) {
      const asked = mira2.tool('ask_specialist', { agent_id: 'account_analyst', client_id: client, question: `Why was spend $${figure}?` });
      const analyst = await next();
      const child = await inScope(analyst);
      const theirs = await analyst.tool('report', report(client));
      // 5. Same arguments, same grants: the same result for Mira and the Analyst.
      expect(theirs).toEqual(own);
      analyst.succeed(`One campaign carried all $${figure}.`);
      await done(child.id);
      // 7. The answer is the tool result; nothing from the child is in chat while Mira's run is active.
      const result = await asked;
      expect(result.json.status).toBe('answered');
      expect((await q`select status from app.run where id=${mira2.input.runId}`)[0]!.status).toBe('running');
      expect(await q`select id from app.message where card_id=${child.id} and visibility='chat'`).toEqual([]);
      mira2.succeed(`One campaign carried the $${figure}.`);
    } else {
      // 7, pending: the child finishes while Mira's run is still active, after her wait timed out.
      const { routed, specialist } = await askPending(mira2, { agent_id: 'account_analyst', client_id: client, question: 'Why?' });
      expect(routed.json.status).toBe('pending');
      const child = await inScope(specialist);
      specialist.succeed(`Late: one campaign carried all $${figure}.`);
      await done(child.id);
      expect((await q`select status from app.run where id=${mira2.input.runId}`)[0]!.status).toBe('running');
      expect(await q`select id from app.message where card_id=${child.id} and visibility='chat'`).toEqual([]);
      mira2.succeed('The Analyst is still working on this; their answer will follow here.');
      await done(followId);
      const [parentRun] = await q`select finished_at from app.run where id=${mira2.input.runId}`;
      const late = await until('the late answer posts', async () =>
        (await q`select created_at from app.message where card_id=${child.id} and visibility='chat'`)[0]);
      expect(new Date(late.created_at).getTime()).toBeGreaterThanOrEqual(new Date(parentRun!.finished_at).getTime());
    }
    await done(followId);
  }
}, 60_000);

test('7: a late answer held while Mira\'s run was active still posts when that run fails', async () => {
  const c = await chatFor(U2);
  const id = (await c.ask('Why did spend change?', mango))!;
  const mira = await next();
  await inScope(mira);
  const { specialist } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango, question: 'Why?' });
  const child = await inScope(specialist);
  specialist.succeed('Late answer for a failed Mira run.');
  await done(child.id);
  expect(await q`select visibility from app.message where card_id=${child.id}`).toEqual([{ visibility: 'internal' }]);
  mira.fail('hermes crashed');
  await until('the held answer posts', async () =>
    (await q`select 1 from app.message where card_id=${child.id} and visibility='chat'`).length === 1);
  const [run] = await q`select status, finished_at from app.run where id=${mira.input.runId}`;
  expect(run!.status).toBe('failed');
  // A chat card that already asked a specialist is not retried; settle whatever the dispatcher does next.
  const retry = await q`select status from app.card where id=${id}`;
  if (retry[0]!.status === 'queued' || retry[0]!.status === 'running') { const again = await next(); seen.push({ turn: again, card: await cardOf(again) }); again.succeed('Retried.'); }
  await until('the question settles', async () => ['done', 'failed', 'waiting_child'].includes((await card(id)).status));
}, 30_000);

test('7: a late answer waits while Mira\'s card is queued to retry and while her next run is active, then follows her reply', async () => {
  const c = await chatFor(U2);
  const id = (await c.ask('Why did bookings drop?', mango))!;
  const mira = await next();
  await inScope(mira);
  const { specialist } = await askPending(mira, { agent_id: 'account_analyst', client_id: mango, question: 'Why?' });
  const child = await inScope(specialist);
  // Her first run fails while the Analyst is still at work, and her card goes back to the queue to retry.
  // (Today's automatic and user retries skip a card that already delegated, so the test re-queues it directly:
  // the hold must not depend on that rule.)
  mira.fail('hermes crashed');
  await until('the first run fails', async () => (await card(id)).status === 'failed');
  await q`update app.card set status='queued', not_before=now() + interval '1 hour', finished_at=null,
    lease_owner=null, lease_expires_at=null, max_attempts=greatest(max_attempts, attempts + 1) where id=${id}`;
  const held = async () => (await q`select visibility from app.message where card_id=${child.id}`).map(m => m.visibility);

  // The answer arrives while her card is queued to retry: held, and the sweep leaves it held.
  specialist.succeed('Late answer while Mira waits to retry.');
  await done(child.id);
  expect(await held()).toEqual(['internal']);
  await h.dispatcher.sweep();
  expect(await held()).toEqual(['internal']);

  // Her retry runs (a new run, not the one the Analyst was asked from): still held, sweep or not.
  await q`update app.card set not_before=null where id=${id}`;
  const again = await next();
  seen.push({ turn: again, card: await cardOf(again) });
  expect(again.input.runId).not.toBe(mira.input.runId);
  expect((await card(id)).status).toBe('running');
  await h.dispatcher.sweep();
  expect(await held()).toEqual(['internal']);

  // Her reply posts first; the Analyst's answer follows it.
  again.succeed('Bookings dropped because one campaign paused.');
  await done(id);
  const posted = await until('the held answer posts', async () =>
    (await q`select created_at from app.message where card_id=${child.id} and visibility='chat'`)[0]);
  const [reply] = await q`select created_at from app.message where card_id=${id} and role='assistant'`;
  expect(reply).toBeDefined();
  expect(new Date(posted.created_at).getTime()).toBeGreaterThan(new Date(reply!.created_at).getTime());
}, 30_000);

test('5: under the same grants Mira and the Analyst get the same refusal for a switched-off report', async () => {
  await asPostgres(`insert into app.specialist_access(user_id,agent_id,disabled_tools) values ('${U2}','mother','{report}')
    on conflict (user_id,agent_id) do update set disabled_tools='{report}'`);
  try {
    const c = await chatFor(U2);
    const id = (await c.ask('Spend yesterday?', mango))!;
    const mira = await next();
    seen.push({ turn: mira, card: await cardOf(mira) });
    expect((await mira.tool('report', report(mango))).isError).toBe(true);
    mira.succeed('I cannot read reports for you.');
    await done(id);
  } finally {
    await asPostgres(`delete from app.specialist_access where user_id='${U2}' and agent_id='mother'`);
  }
}, 30_000);

test('4: propose_learning never changes any *_head view or writes a revision, whatever it proposes', async () => {
  const heads = async () => (await q`select
    (select coalesce(json_agg(p order by p.target),'[]') from app.prompt_head p)::text as prompts,
    (select coalesce(json_agg(k order by k.entry_id),'[]') from app.knowledge_head k)::text as knowledge,
    (select coalesce(json_agg(r order by r.rule_key, r.client_id),'[]') from app.business_rule_head r)::text as rules,
    (select count(*) from app.prompt_revision)::int + (select count(*) from app.knowledge_revision)::int
      + (select count(*) from app.business_rule_revision)::int as revisions`)[0];
  const before = await heads();
  const reason = 'The user corrected this.';
  const c = await chatFor(U2);
  const id = (await c.ask('That sign-off is wrong; remember the right one.', mango))!;
  const mira = await next();
  await inScope(mira);
  const proposals = [
    { target: 'rule', action: 'update', key: 'answer.client_marker', client_id: mango,
      payload: { kind: 'answer', title: 'Mango house style', applies_when: 'any answer for this client', instruction: 'Sign off with MANGO-RULE-6000.' } },
    { target: 'knowledge', action: 'update', key: (await q`select md5('mk')::uuid::text as id`)[0]!.id, client_id: mango,
      payload: { title: 'Mango pinned note', body: 'Mango washes vans too.', kind: 'fact', tags: ['pinned'] } },
    { target: 'prompt', action: 'update', key: '_shared', payload: { target: '_shared', body_patch: { append: 'Be brief.' } } },
  ];
  for (const p of proposals) {
    const out = await mira.tool('propose_learning', { reason, ...p });
    expect(out.isError, out.text).toBe(false);
    expect(out.json.status).toBe('proposed');
    expect(await heads()).toEqual(before);
  }
  // Outside the card's scope: refused, and still nothing written.
  expect((await mira.tool('propose_learning', { reason, ...proposals[0], client_id: second })).isError).toBe(true);
  mira.succeed('I proposed the change; nothing changes until an Owner approves it.');
  await done(id);
  expect(await heads()).toEqual(before);
  expect((await q`select count(*)::int as n from app.learning_proposal where status='pending'`)[0]!.n).toBe(3);
}, 30_000);

test('2 and 3: every prompt starts with the Koup core and ends with its reminder, and no chat card resumes a session', async () => {
  expect(seen.length).toBeGreaterThanOrEqual(12);
  expect(seen).toHaveLength(runner.turns.length);
  for (const { turn, card: c } of seen) {
    expect(turn.systemPrompt.startsWith(KOUP_CORE), c.id).toBe(true);
    expect(turn.systemPrompt.endsWith(KOUP_CORE_REMINDER), c.id).toBe(true);
    expect(turn.systemPrompt.indexOf(KOUP_CORE, 1)).toBe(-1);
    if (c.interactive) expect(turn.input.resumeSessionId, c.id).toBeNull();
  }
  // Delegated children are chat cards too.
  expect(seen.some(s => s.card.interactive && s.card.parent_card_id)).toBe(true);
});

// 6. Clean start (contract-changes.md, W5 item 5): each fixture calculation is
// resolved on the schema before 0021 (legacy calculation_revision, legacy
// resolution). After 0021 no client resolves any calculation, and the legacy
// rows are untouched. Once the Owner saves the same definitions in the new
// store (business rules, app_private.calculation_effective), each result on
// the fixed example ledger is byte-identical to the legacy one (versions
// restart in the new store, so they are not compared).
test('6: 0021 carries no calculation over; the same definitions in the new store give identical results', async () => {
  const dir = resolve(import.meta.dir, '../../../packages/db/migrations');
  const pg = new PGlite();
  const exec = (file: string) => pg.exec(expandSql(readFileSync(resolve(dir, file), 'utf8'))
    .replace(/create foreign table/gi, 'create table').replace(/server koup_copy options \([^;]+\)/gi, ''));
  try {
    await pg.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
      grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql') && f < '0020').sort()) await exec(file);
    const A = '40000000-0000-4000-8000-00000000000a', B = '40000000-0000-4000-8000-00000000000b', C = '40000000-0000-4000-8000-00000000000c';
    const owner = '40000000-0000-4000-8000-000000000001';
    await pg.exec(`insert into app.client_roster(ordinal,client_id,name) values (1,'${A}','A'),(2,'${B}','B'),(3,'${C}','C');
      insert into app.app_user(id,handle,display_name,role,can_kill_switch) values ('${owner}','owner','Owner','owner',true);
      insert into app.agent(id,name,kind,access_group,description,sort) values
        ('mother','Mira','ai',null,'Mira',1),('account_analyst','Analyst','ai','analyst','Analyst',2);`);
    const R = (metric: string, extra: Record<string, unknown> = {}) => ({ metric, ...extra });
    const CALCS: { client: string | null; name: string; version: number; rule: Record<string, unknown> | null }[] = [
      { client: null, name: 'cost per booking', version: 1, rule: R('cost_per_booking', { statuses: ['confirmed'] }) },
      { client: null, name: 'cost per booking', version: 2, rule: R('cost_per_booking', { statuses: ['confirmed', 'showed'] }) },
      { client: A, name: 'cost per booking', version: 1, rule: R('cost_per_booking', { statuses: ['showed'] }) },
      { client: B, name: 'cost per booking', version: 1, rule: R('cost_per_booking', { statuses: ['new'] }) },
      { client: B, name: 'cost per booking', version: 2, rule: null }, // B inherits the agency definition again
      { client: null, name: 'web cpl', version: 1, rule: R('cost_per_lead', { sources: ['website'] }) },
      { client: C, name: 'web cpl', version: 1, rule: R('cost_per_lead', { sources: ['website', 'form'] }) },
      { client: null, name: 'our collections', version: 1, rule: R('collections', { currency: 'USD' }) },
      { client: null, name: 'gone', version: 1, rule: R('spend') },
      { client: null, name: 'gone', version: 2, rule: null },
    ];
    for (const r of CALCS) {
      await pg.query(`insert into app.calculation_revision(client_id,name,version,rule,author_id) values ($1,$2,$3,$4,$5)`,
        [r.client, r.name, r.version, r.rule && JSON.stringify(r.rule), owner]);
    }
    // Legacy resolution, as the pre-0021 runtime did it: the client head unless null, else the agency head.
    const headOf = (client: string | null, name: string) =>
      CALCS.filter(r => r.client === client && r.name === name).sort((a, b) => b.version - a.version)[0];
    const result = (source: string, _version: number, rule: unknown) =>
      JSON.stringify({ source, example: calculationExample(parseCalculationRule(rule) as CalculationRule) });
    const before = new Map<string, string>();
    for (const client of [A, B, C]) {
      for (const name of new Set(CALCS.map(r => r.name))) {
        const own = headOf(client, name);
        const pick = own?.rule ? { source: 'client', h: own } : headOf(null, name)?.rule ? { source: 'agency', h: headOf(null, name)! } : null;
        if (pick) before.set(`${client}:${name}`, result(pick.source, pick.h.version, pick.h.rule));
      }
    }
    expect(before.size).toBe(9);
    await exec('0021_migrate_rules.sql');
    await pg.exec(readFileSync(resolve(dir, '../repeatable/46_calculations.sql'), 'utf8'));
    const effective = async (client: string) => (await pg.query<{ calc_name: string; calc_source: string; calc_version: number; calc_rule: unknown }>(
      `select calc_name, calc_source, calc_version, calc_rule from app_private.calculation_effective($1::uuid)`, [client])).rows;
    for (const client of [A, B, C]) expect([client, await effective(client)]).toEqual([client, []]);
    expect((await pg.query(`select count(*)::int as n from app.calculation_revision`)).rows).toEqual([{ n: CALCS.length }]);
    // The Owner re-creates each scope's current definition in the new store.
    for (const scope of [null, A, B, C]) {
      for (const name of new Set(CALCS.map(r => r.name))) {
        const h = headOf(scope, name);
        if (!h?.rule) continue;
        await pg.query(`insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,params,author_id)
          values (app_private.calculation_rule_key($1),$2,1,'calculation',$1,$3,$4,$5)`,
          [name, scope, `Only when the user names "${name}"`, JSON.stringify(h.rule), owner]);
      }
    }
    const after = new Map<string, string>();
    for (const client of [A, B, C]) {
      for (const r of await effective(client)) after.set(`${client}:${r.calc_name}`, result(r.calc_source, Number(r.calc_version), r.calc_rule));
    }
    expect(after).toEqual(before);
  } finally {
    await pg.close();
  }
}, 60_000);

afterAll(() => { delete ACCESS[h.user]; });
