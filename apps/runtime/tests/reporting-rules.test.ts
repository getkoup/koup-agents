import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { ReportingRule, ReportingRuleDraft, ReportingRuleHistory, ReportingRulePreview } from '@koup-agents/contracts';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { CONFIRMATION_TTL_MS, publishReportingRule, syntheticLines } from '../src/reporting-rules.ts';
import { FakeRunner } from '../src/runner/fake.ts';

// Synthetic in-memory PostgreSQL with every real migration and grant, and the
// real signed-in router. No listener, worker, model or persistent database.
const pg = new PGlite();
function query(conn: PGlite | Transaction) {
  return Object.assign(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = parts.reduce((text, part, i) => text + '$' + i + part);
    return (await conn.query(sql, args)).rows;
  }, { json: JSON.stringify });
}
const sql = Object.assign(query(pg), {
  begin: <T>(fn: (tx: database.Tx) => Promise<T>) => pg.transaction(conn => fn(query(conn) as unknown as database.Tx)),
});
const origin = 'http://127.0.0.1:4400';
const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
const app = createApp(cfg, new FakeRunner());
const owner = crypto.randomUUID(), admin = crypto.randomUUID(), member = crypto.randomUUID();
const legacyOwner = crypto.randomUUID(), holder = crypto.randomUUID();
const client = crypto.randomUUID(), second = crypto.randomUUID(), hidden = crypto.randomUUID();
let restore: () => void;

beforeAll(async () => {
  await pg.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
    grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
  for (const folder of ['migrations', 'repeatable']) {
    const dir = resolve(import.meta.dir, '../../../packages/db', folder);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
      await pg.exec(expandSql(readFileSync(resolve(dir, file), 'utf8'))
        .replace(/create foreign table/gi, 'create table').replace(/server koup_copy options \([^;]+\)/gi, ''));
    }
  }
  await pg.exec('reset role; set session authorization koup_agents_api');
  await sql`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Assigned'),(2,${second},'Second'),(3,${hidden},'PRIVATE client')`;
  await sql`insert into app.app_user(id,handle,display_name,role,can_kill_switch,can_admin) values
    (${owner},'owner','Owner','owner',true,true), (${admin},'ops','Admin','ops_manager',false,true),
    (${member},'member','Member','account_manager',false,false), (${legacyOwner},'legacy','Legacy','owner',false,true),
    (${holder},'holder','Holder','ops_manager',true,true)`;
  await sql`insert into app.user_client_access values (${owner},${client}),(${owner},${second}),(${member},${client}),
    (${admin},${client}),(${holder},${client})`;
  const pool = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  restore = () => pool.mockRestore();
}, 30000);
afterAll(async () => { restore?.(); await pg.close(); });

async function call<T = unknown>(actor: string, path: string, status = 200, method = 'GET', body?: unknown) {
  const res = await app.handle(new Request(origin + '/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, actor), 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  const text = await res.text();
  expect(res.status, method + ' ' + path).toBe(status);
  if (status === 200) expect(res.headers.get('cache-control')).toBe('private, no-store');
  expect(text).not.toContain('PRIVATE');
  expect(text).not.toContain(hidden);
  return JSON.parse(text) as T;
}
const scope = (id: string | null) => id ?? 'agency';
const history = (id: string | null, actor = owner, status = 200) =>
  call<ReportingRuleHistory>(actor, `/reporting-rules?expectedUserId=${actor}&scope=${scope(id)}`, status);
const rule = (order: ReportingRule['order'], includeCollections: boolean, separateDm: boolean): ReportingRule =>
  ({ order, includeCollections, separateDm });
const draft = (h: ReportingRuleHistory, change: ReportingRuleDraft['change']): ReportingRuleDraft => ({ target: h.target, change });
const preview = (d: unknown, actor: string = owner, status = 200) => call<ReportingRulePreview>(actor, '/reporting-rules/preview', status, 'POST', d);
const publish = (p: Pick<ReportingRulePreview, 'draft' | 'confirmation'>, status = 200, actor: string = owner) =>
  call<ReportingRuleHistory>(actor, '/reporting-rules/publish', status, 'POST', { draft: p.draft, confirmation: p.confirmation, confirm: true });
async function apply(id: string | null, change: ReportingRuleDraft['change']) {
  return publish(await preview(draft(await history(id), change)));
}
const count = async () => {
  const [r] = await sql`select (select count(*) from app.reporting_rule_revision)::int as revisions,
    (select count(*) from app.audit_log)::int as audits`;
  return r as { revisions: number; audits: number };
};

test('missing history is version 0 with neutral defaults, and only the current Owner may manage it', async () => {
  const agency = await history(null);
  expect(agency).toEqual({ target: { expectedUserId: owner, clientId: null, agencyVersion: 0, clientVersion: 0 },
    effective: { source: 'default', version: 0, rule: rule('as_asked', false, false) }, revisions: [] });
  expect((await history(client)).target).toEqual({ expectedUserId: owner, clientId: client, agencyVersion: 0, clientVersion: 0 });
  // Admin, member, an Owner role without the kill switch, and a kill-switch holder without the Owner role.
  for (const actor of [admin, member, legacyOwner, holder]) {
    await history(null, actor, 403);
    await preview(draft({ ...agency, target: { ...agency.target, expectedUserId: actor } }, { kind: 'publish', rule: rule('as_asked', true, false) }), actor, 403);
  }
  // Another identity on screen, an unassigned or unknown client.
  await call(owner, `/reporting-rules?expectedUserId=${admin}&scope=agency`, 403);
  await history(hidden, owner, 404);
  await history(crypto.randomUUID(), owner, 404);
  await preview(draft({ ...agency, target: { ...agency.target, clientId: hidden } }, { kind: 'publish', rule: rule('as_asked', true, false) }), owner, 404);
  // A view-as session never reaches these routes, even as a GET.
  const previewId = crypto.randomUUID();
  await sql`insert into app.support_preview(owner_id,user_id,id) values (${owner},${member},${previewId})`;
  const res = await app.handle(new Request(origin + `/api/reporting-rules?expectedUserId=${owner}&scope=agency`, {
    headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, `${owner}:${member}:${previewId}`) },
  }), { requestIP: () => null, timeout() {} });
  expect(res.status).toBe(403);
  const d = draft(agency, { kind: 'publish', rule: rule('booking_value_first', true, true) });
  const p = await preview(d);
  for (const actor of [member, admin, holder, legacyOwner, `${owner}:${member}:${previewId}`]) {
    await preview(d, actor, 403);
    await publish(p, 403, actor);
  }
  expect((await count()).revisions).toBe(0);
  await sql`delete from app.support_preview where owner_id=${owner}`;
  // Unauthenticated.
  const anon = await app.handle(new Request(origin + '/api/reporting-rules?scope=agency'), { requestIP: () => null, timeout() {} });
  expect(anon.status).toBe(401);
});

test('strict inputs reject extra keys, missing scope, free text and invalid versions', async () => {
  for (const q of ['', `?expectedUserId=${owner}`, '?scope=agency', `?expectedUserId=${owner}&scope=agency&x=1`,
    `?expectedUserId=${owner}&scope=agency&scope=agency`, `?expectedUserId=${owner}&scope=everyone`,
    `?expectedUserId=${owner.toUpperCase()}&scope=agency`, `?expectedUserId=${owner}&scope=${client.toUpperCase()}`]) {
    await call(owner, '/reporting-rules' + q, 400);
  }
  const h = await history(null);
  const good = draft(h, { kind: 'publish', rule: rule('booking_value_first', true, true) });
  const { clientId: _, ...noScope } = good.target;
  const bads: unknown[] = [
    { ...good, extra: 1 },
    { ...good, target: noScope },
    { ...good, target: { ...good.target, clientVersion: 1 } },
    { ...good, target: { ...good.target, agencyVersion: -1 } },
    { ...good, target: { ...good.target, agencyVersion: 1.5 } },
    { ...good, target: { ...good.target, agencyVersion: '0' } },
    { ...good, change: { kind: 'publish', rule: { ...good.change.kind === 'publish' && good.change.rule, note: 'Always lead with revenue' } } },
    { ...good, change: { kind: 'publish', rule: { order: 'revenue first please', includeCollections: true, separateDm: true } } },
    { ...good, change: { kind: 'publish', rule: { order: 'as_asked', includeCollections: 'yes', separateDm: true } } },
    { ...good, change: { kind: 'publish', rule: { order: 'as_asked', separateDm: true } } },
    draft(h, { kind: 'publish', rule: rule('collections_first', false, true) }),
    { ...good, change: { kind: 'publish', text: 'Always separate DM leads' } },
    { ...good, change: { kind: 'restore', version: -1 } },
    { ...good, change: { kind: 'restore', version: 1, rule: good.change.kind === 'publish' && good.change.rule } },
    { ...good, change: { kind: 'teach', text: 'Remember this' } },
    { ...good, before: { lines: ['fake'] } },
    'not json',
  ];
  for (const body of bads) await preview(body, owner, 400);
  // Restoring needs an earlier version, and an unchanged choice is not a publish.
  await preview(draft(h, { kind: 'restore', version: 0 }), owner, 400);
  await preview(draft(h, { kind: 'publish', rule: rule('as_asked', true, false) })).then(async p => {
    for (const body of [{ draft: p.draft, confirmation: p.confirmation }, { draft: p.draft, confirmation: p.confirmation, confirm: false },
      { draft: p.draft, confirmation: p.confirmation, confirm: true, before: p.before },
      { draft: p.draft, confirmation: 'trust me', confirm: true }, { draft: p.draft, confirm: true }]) {
      await call(owner, '/reporting-rules/publish', 400, 'POST', body);
    }
  });
  expect((await count()).revisions).toBe(0);
});

test('preview is synthetic, deterministic, recomputed server-side and writes nothing', async () => {
  const h = await history(null);
  const before = await count();
  const d = draft(h, { kind: 'publish', rule: rule('collections_first', true, true) });
  const a = await preview(d), b = await preview(d);
  expect(await count()).toEqual(before);
  expect(a.draft).toEqual(d);
  expect(a.synthetic).toBe(true);
  expect(a.before).toEqual(b.before);
  expect(a.after).toEqual(b.after);
  expect(a.confirmation).not.toBe(b.confirmation);
  expect(a.before.effective).toEqual({ source: 'default', version: 0, rule: rule('as_asked', false, false) });
  expect(a.after.effective).toEqual({ source: 'agency', version: 1, rule: rule('collections_first', true, true) });
  expect(a.before.lines).toEqual(syntheticLines(rule('as_asked', false, false)));
  expect(a.before.lines[0]).toContain('Synthetic example');
  expect(a.before.lines.join('\n')).not.toMatch(/Square|DM bookings/);
  expect(a.after.lines[1]).toStartWith('Square collections');
  expect(a.after.lines[2]).toStartWith('Expected booking value');
  const all = a.after.lines.join('\n');
  expect(all).toContain('DM bookings');
  expect(all).toContain('3 of the 8');
  expect(all).toContain('USD 400 net');
  expect(all).toContain('Square collections unavailable');
  expect(all).not.toMatch(/₹|DM leads|Meta spend/);
  for (const line of a.before.lines) expect(a.after.lines).toContain(line);
  expect(a.before.lines.join('\n')).toMatch(/USD 600.*partial.*priced at USD 0.*2 unpriced/);
  const bookingFirst = syntheticLines(rule('booking_value_first', true, false));
  expect(bookingFirst[1]).toBe(a.after.lines[2]!);
  expect(bookingFirst[2]).toBe(a.after.lines[1]!);
  expect(bookingFirst.join('\n')).not.toContain('DM bookings');
});

test('publish, precedence, restore as a new version, and audited safe metadata', async () => {
  const agency1 = await apply(null, { kind: 'publish', rule: rule('booking_value_first', true, true) });
  expect(agency1.target).toEqual({ expectedUserId: owner, clientId: null, agencyVersion: 1, clientVersion: 0 });
  expect(agency1.effective).toEqual({ source: 'agency', version: 1, rule: rule('booking_value_first', true, true) });
  // A client with no override inherits, and its first override replaces all three choices.
  expect((await history(client)).effective.source).toBe('agency');
  const client1 = await apply(client, { kind: 'publish', rule: rule('as_asked', false, false) });
  expect(client1.target).toEqual({ expectedUserId: owner, clientId: client, agencyVersion: 1, clientVersion: 1 });
  expect(client1.effective).toEqual({ source: 'client', version: 1, rule: rule('as_asked', false, false) });
  expect((await history(second)).effective).toEqual(agency1.effective);
  // Later agency edits do not reach an overriding client.
  const agency2 = await apply(null, { kind: 'publish', rule: rule('collections_first', true, true) });
  expect((await history(client)).effective).toEqual(client1.effective);
  // Restoring version 0 appends a null so the client resumes inheritance.
  const client2 = await apply(client, { kind: 'restore', version: 0 });
  expect(client2.revisions[0]).toMatchObject({ version: 2, rule: null, restoredVersion: 0 });
  expect(client2.effective).toEqual(agency2.effective);
  // Restoring an earlier version copies its snapshot into a new version.
  const client3 = await apply(client, { kind: 'restore', version: 1 });
  expect(client3.revisions.map(r => [r.version, r.rule, r.restoredVersion])).toEqual([
    [3, rule('as_asked', false, false), 1], [2, null, 0], [1, rule('as_asked', false, false), null]]);
  expect(client3.effective).toEqual({ source: 'client', version: 3, rule: rule('as_asked', false, false) });
  // Agency restore of version 0 returns everyone without an override to neutral.
  const agency3 = await apply(null, { kind: 'restore', version: 0 });
  expect(agency3.effective).toEqual({ source: 'default', version: 0, rule: rule('as_asked', false, false) });
  expect((await history(second)).effective.source).toBe('default');
  expect((await history(client)).target).toEqual({ expectedUserId: owner, clientId: client, agencyVersion: 3, clientVersion: 3 });
  const audits = (await sql`select actor_user_id, action, target_id, client_id, details from app.audit_log
    where action='reporting_rule_update' order by id`) as (Record<string, unknown> & { details: Record<string, unknown> })[];
  expect(audits).toHaveLength(6);
  expect(audits[3]).toEqual({ actor_user_id: owner, action: 'reporting_rule_update', target_id: client, client_id: client,
    details: { scope: 'client', kind: 'restore', version: 2, restoredVersion: 0, rule: null } });
  for (const a of audits) expect(Object.keys(a.details).sort()).toEqual(['kind', 'restoredVersion', 'rule', 'scope', 'version']);
  // History is bounded.
  for (let i = 0; i < 22; i++) {
    await apply(second, { kind: 'publish', rule: rule(i % 2 ? 'as_asked' : 'collections_first', true, false) });
  }
  const long = await history(second);
  expect(long.revisions).toHaveLength(20);
  expect(long.revisions[0]?.version).toBe(22);
  expect(long.target.clientVersion).toBe(22);
});

test('tampered, stale, replayed, expired and concurrent approvals are refused', async () => {
  const h = await history(client);
  const p = await preview(draft(h, { kind: 'publish', rule: rule('booking_value_first', false, false) }));
  const flip = (s: string) => s.slice(0, -2) + (s.at(-2) === 'A' ? 'B' : 'A') + s.at(-1);
  await publish({ ...p, confirmation: flip(p.confirmation) }, 409);
  await publish({ ...p, draft: { ...p.draft, change: { kind: 'publish', rule: rule('booking_value_first', true, false) } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, clientId: second } } }, 409);
  // A confirmation is bound to its Owner and secret.
  const other = { ...cfg, sessionSecret: crypto.randomUUID() } as Config;
  const forged = await sql.begin(tx => publishReportingRule(tx, other.sessionSecret, owner,
    { draft: p.draft, confirmation: p.confirmation, confirm: true }).then(() => 'ok', e => e.status));
  expect(forged).toBe(409);
  // Expired.
  const expired = await sql.begin(tx => publishReportingRule(tx, cfg.sessionSecret, owner,
    { draft: p.draft, confirmation: p.confirmation, confirm: true }, Date.now() + CONFIRMATION_TTL_MS + 1).then(() => 'ok', e => e.status));
  expect(expired).toBe(409);
  // Two concurrent approvals of one preview: exactly one appends.
  const results = await Promise.all([0, 1].map(() => app.handle(new Request(origin + '/api/reporting-rules/publish', {
    method: 'POST', headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, owner), 'content-type': 'application/json' },
    body: JSON.stringify({ draft: p.draft, confirmation: p.confirmation, confirm: true }),
  }), { requestIP: () => null, timeout() {} }).then(r => r.status)));
  expect(results.sort()).toEqual([200, 409]);
  // Replay after success.
  await publish(p, 409);
  // A client preview expires when the agency changes.
  const c = await history(client);
  const pending = await preview(draft(c, { kind: 'publish', rule: rule('collections_first', true, true) }));
  await apply(null, { kind: 'publish', rule: rule('as_asked', true, true) });
  await publish(pending, 409);
  await publish({ ...pending, draft: { ...pending.draft, target: (await history(client)).target } }, 409);
  // An agency preview expires when override coverage changes, even for a client this Owner cannot see.
  const a = await history(null);
  const agencyPending = await preview(draft(a, { kind: 'publish', rule: rule('booking_value_first', true, true) }));
  expect(JSON.stringify(agencyPending)).not.toContain(client);
  await sql`insert into app.reporting_rule_revision(client_id,version,rule,author_id)
    values (${hidden},1,'{"order":"as_asked","includeCollections":false,"separateDm":false}',${owner})`;
  await publish(agencyPending, 409);
  await sql`insert into app.reporting_rule_revision(client_id,version,rule,restored_version,author_id)
    values (${hidden},2,null,0,${owner})`;
  await publish(agencyPending, 409); // reset still advances the reviewed client head
  expect((await history(null)).target.agencyVersion).toBe(a.target.agencyVersion);
  await publish(await preview(draft(a, { kind: 'publish', rule: rule('booking_value_first', true, true) })));
  // Losing the client between preview and publish.
  const s = await history(second);
  const lost = await preview(draft(s, { kind: 'publish', rule: rule('booking_value_first', false, true) }));
  await sql`delete from app.user_client_access where user_id=${owner} and client_id=${second}`;
  await publish(lost, 404);
  await sql`insert into app.user_client_access values (${owner},${second})`;
  // Losing the Owner role between preview and publish.
  const agencyNow = await history(null);
  const demoted = await preview(draft(agencyNow, { kind: 'restore', version: 0 }));
  await sql`update app.app_user set can_kill_switch=false where id=${owner}`;
  await publish(demoted, 403);
  await sql`update app.app_user set can_kill_switch=true where id=${owner}`;
  await publish(demoted);
});

test('storage is append-only with one version per scope and no free text', async () => {
  const dup = (id: string | null) => sql`insert into app.reporting_rule_revision(client_id,version,rule,author_id)
    values (${id}::uuid,1,null,${owner})`.then(() => 'ok', e => e.code);
  expect(await dup(null)).toBe('23505');
  expect(await dup(client)).toBe('23505');
  const insert = (rule: string, version = 999) => sql`insert into app.reporting_rule_revision(client_id,version,rule,author_id)
    values (null,${version},${rule}::jsonb,${owner})`.then(() => 'ok', e => e.code);
  expect(await insert('{"order":"as_asked","includeCollections":false,"separateDm":false,"note":"x"}')).toBe('23514');
  expect(await insert('{"order":"anything","includeCollections":false,"separateDm":false}')).toBe('23514');
  expect(await insert('{"order":"as_asked","includeCollections":"no","separateDm":false}')).toBe('23514');
  expect(await insert('null', 0)).toBe('23514');
  const valid = rule('as_asked', false, false);
  const invalid = [{}, ...Object.keys(valid).map(key => Object.fromEntries(Object.entries(valid).filter(([k]) => k !== key))),
    { ...valid, order: null }, { ...valid, order: 'collections_first' }, null];
  for (const value of invalid) expect(await insert(JSON.stringify(value)), JSON.stringify(value)).toBe('23514');
  const [reset] = await sql`insert into app.reporting_rule_revision(client_id,version,rule,restored_version,author_id)
    values (null,1000,null,0,${owner}) returning rule is null as cleared`;
  expect(reset).toEqual({ cleared: true });
  expect(await sql`update app.reporting_rule_revision set rule=null where version=1`.then(() => 'ok', e => e.code)).toBe('42501');
  expect(await sql`delete from app.reporting_rule_revision where version=1`.then(() => 'ok', e => e.code)).toBe('42501');
  const [grants] = await sql`select has_table_privilege('koup_agents_api','app.reporting_rule_revision','INSERT') as ins,
    has_table_privilege('koup_ai_runtime','app.reporting_rule_revision','SELECT') as mcp,
    has_table_privilege('koup_agents_api','app.preference_revision','UPDATE') as other`;
  expect(grants).toEqual({ ins: true, mcp: false, other: true });
});
