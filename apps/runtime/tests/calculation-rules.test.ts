import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type {
  CalculationDraft, CalculationHistory, CalculationList, CalculationPreview, CalculationRule,
} from '@koup-agents/contracts';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import { CONFIRMATION_TTL_MS, publishCalculation, sessionBinding } from '../src/calculation-rules.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';

// Synthetic in-memory PostgreSQL with every real migration and grant, and the
// real signed-in router. No listener, worker, model or persistent database.
const pg = new PGlite();
function query(conn: PGlite | Transaction) {
  return Object.assign(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const text = parts.reduce((t, part, i) => t + '$' + i + part);
    return (await conn.query(text, args)).rows;
  }, { json: JSON.stringify });
}
const sql = Object.assign(query(pg), {
  begin: <T>(fn: (tx: database.Tx) => Promise<T>) => pg.transaction(conn => fn(query(conn) as unknown as database.Tx)),
});
const origin = 'http://127.0.0.1:4400';
const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
const app = createApp(cfg, new FakeRunner());
const owner = crypto.randomUUID(), admin = crypto.randomUUID(), member = crypto.randomUUID(), other = crypto.randomUUID();
const legacyOwner = crypto.randomUUID(), holder = crypto.randomUUID(), gone = crypto.randomUUID();
const client = crypto.randomUUID(), second = crypto.randomUUID(), hidden = crypto.randomUUID();
// A canary that must never appear in URLs, audit rows, logs or error bodies.
const CANARY = 'zebra canary';
const SIGNED_AT = Date.now();
let restore: () => void;
const logged: string[] = [];

const ROOT = resolve(import.meta.dir, '../../../packages/db');
const load = (file: string) => expandSql(readFileSync(file, 'utf8'))
  .replace(/create foreign table/gi, 'create table').replace(/server koup_copy options \([^;]+\)/gi, '');

beforeAll(async () => {
  await pg.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
    grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
  for (const folder of ['migrations', 'repeatable']) {
    const dir = resolve(ROOT, folder);
    for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) await pg.exec(load(resolve(dir, file)));
  }
  await pg.exec('reset role; set role koup_agents_api');
  await sql`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Assigned'),(2,${second},'Second'),(3,${hidden},'PRIVATE client')`;
  await sql`insert into app.app_user(id,handle,display_name,role,can_kill_switch,can_admin) values
    (${owner},'owner','Owner','owner',true,true), (${admin},'ops','Admin','ops_manager',false,true),
    (${member},'member','Member','account_manager',false,false), (${other},'other','Other','media_buyer',false,false),
    (${legacyOwner},'legacy','Legacy','owner',false,true), (${holder},'holder','Holder','ops_manager',true,true),
    (${gone},'gone','Gone','account_manager',false,false)`;
  await sql`insert into app.user_client_access values (${owner},${client}),(${owner},${second}),(${member},${client}),
    (${other},${client}),(${admin},${client}),(${holder},${client}),(${gone},${client})`;
  const pool = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  const out = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  const err = spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  restore = () => { pool.mockRestore(); out.mockRestore(); err.mockRestore(); };
}, 30000);
afterAll(async () => {
  restore?.();
  expect(logged.join('\n')).not.toContain('zebra');
  await pg.close();
});

const cookie = (actor: string, at = SIGNED_AT) => COOKIE + '=' + signSession(cfg.sessionSecret, actor, at);
const handle = (actor: string, path: string, method = 'GET', body?: unknown, at = SIGNED_AT) => app.handle(new Request(origin + '/api' + path, {
  method, headers: { cookie: cookie(actor, at), 'content-type': 'application/json' },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
}), { requestIP: () => null, timeout() {} });
async function call<T = unknown>(actor: string, path: string, status = 200, method = 'GET', body?: unknown, at = SIGNED_AT) {
  expect(path).not.toContain('zebra');
  const res = await handle(actor, path, method, body, at);
  const text = await res.text();
  expect(res.status, method + ' ' + path + ' ' + text).toBe(status);
  if (status === 200) expect(res.headers.get('cache-control')).toBe('private, no-store');
  else expect(text).not.toContain('zebra');
  expect(text).not.toContain('PRIVATE');
  expect(text).not.toContain(hidden);
  return JSON.parse(text) as T;
}
const scope = (id: string | null) => id ?? 'agency';
const list = (id: string | null, actor = owner, status = 200) =>
  call<CalculationList>(actor, `/calculation-rules?expectedUserId=${actor}&scope=${scope(id)}`, status);
const history = (id: string | null, name: string, actor = owner, status = 200) =>
  call<CalculationHistory>(actor, '/calculation-rules/history', status, 'POST', { expectedUserId: actor, clientId: id, name });
const draft = (h: CalculationHistory, change: CalculationDraft['change']): CalculationDraft => ({ target: h.target, change });
const preview = (d: unknown, actor: string = owner, status = 200, at = SIGNED_AT) =>
  call<CalculationPreview>(actor, '/calculation-rules/preview', status, 'POST', d, at);
const publish = (p: Pick<CalculationPreview, 'draft' | 'confirmation'>, status = 200, actor: string = owner, at = SIGNED_AT) =>
  call<CalculationHistory>(actor, '/calculation-rules/publish', status, 'POST', { draft: p.draft, confirmation: p.confirmation, confirm: true }, at);
const propose = (id: string | null, name: string, rule: unknown, actor = member, status = 200) =>
  call<{ id: string }>(actor, '/calculation-rules/propose', status, 'POST', { expectedUserId: actor, clientId: id, name, rule });
const decline = (id: string | null, name: string, proposalId: string, actor = owner, status = 200) =>
  call<{ declined: true }>(actor, '/calculation-rules/decline', status, 'POST', { expectedUserId: actor, clientId: id, name, proposalId });
async function apply(id: string | null, name: string, change: CalculationDraft['change']) {
  return publish(await preview(draft(await history(id, name), change)));
}
const count = async () => {
  const [r] = await sql`select (select count(*) from app.calculation_revision)::int as revisions,
    (select count(*) from app.calculation_proposal)::int as proposals,
    (select count(*) from app.calculation_decision)::int as decisions,
    (select count(*) from app.audit_log)::int as audits`;
  return r as { revisions: number; proposals: number; decisions: number; audits: number };
};

const CPL: CalculationRule = { metric: 'cost_per_lead', sources: ['website', 'form'] };
const LEADS: CalculationRule = { metric: 'leads', sources: ['dm', 'website', 'form'] };
const CPB: CalculationRule = { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] };
const SPEND: CalculationRule = { metric: 'spend' };
const NAME = 'our web cpl';

test('nothing exists by default, and only the current Owner may manage calculations', async () => {
  expect(await list(null)).toEqual({ items: [], pending: [] });
  expect(await list(client)).toEqual({ items: [], pending: [] });
  const agency = await history(null, NAME);
  expect(agency).toEqual({ target: { expectedUserId: owner, clientId: null, name: NAME, agencyVersion: 0, clientVersion: 0 },
    effective: null, revisions: [] });
  const change = { kind: 'publish', rule: CPL } as const;
  // Admin, member, an Owner role without the kill switch, and a kill-switch holder without the Owner role.
  for (const actor of [admin, member, legacyOwner, holder]) {
    await list(null, actor, 403);
    await history(null, NAME, actor, 403);
    await preview(draft({ ...agency, target: { ...agency.target, expectedUserId: actor } }, change), actor, 403);
    await decline(null, NAME, crypto.randomUUID(), actor, 403);
  }
  // Another identity on screen, an unassigned or unknown client.
  await call(owner, `/calculation-rules?expectedUserId=${admin}&scope=agency`, 403);
  await call(owner, '/calculation-rules/history', 403, 'POST', { expectedUserId: admin, clientId: null, name: NAME });
  await list(hidden, owner, 404);
  await list(crypto.randomUUID(), owner, 404);
  await history(hidden, NAME, owner, 404);
  await preview(draft({ ...agency, target: { ...agency.target, clientId: hidden } }, change), owner, 404);
  // View as never reaches any route, including suggestions.
  const previewId = crypto.randomUUID();
  await sql`insert into app.support_preview(owner_id,user_id,id) values (${owner},${member},${previewId})`;
  const viewAs = `${owner}:${member}:${previewId}`;
  expect((await handle(viewAs, `/calculation-rules?expectedUserId=${owner}&scope=agency`)).status).toBe(403);
  expect((await handle(viewAs, '/calculation-rules/history', 'POST', { expectedUserId: owner, clientId: null, name: NAME })).status).toBe(403);
  for (const expectedUserId of [owner, member]) {
    expect((await handle(viewAs, '/calculation-rules/propose', 'POST', { expectedUserId, clientId: null, name: NAME, rule: CPL })).status).toBe(403);
  }
  const p = await preview(draft(agency, change));
  for (const actor of [member, admin, holder, legacyOwner, viewAs]) {
    await preview(draft(agency, change), actor, 403);
    await publish(p, 403, actor);
  }
  expect(await count()).toMatchObject({ revisions: 0, proposals: 0 });
  await sql`delete from app.support_preview where owner_id=${owner}`;
  const anon = await app.handle(new Request(origin + '/api/calculation-rules?scope=agency'), { requestIP: () => null, timeout() {} });
  expect(anon.status).toBe(401);
  const anonPropose = await app.handle(new Request(origin + '/api/calculation-rules/propose', { method: 'POST', body: '{}' }),
    { requestIP: () => null, timeout() {} });
  expect(anonPropose.status).toBe(401);
});

test('strict inputs: canonical names, typed rules only, no extra fields and no echoed text', async () => {
  for (const q of ['', `?expectedUserId=${owner}`, '?scope=agency', `?expectedUserId=${owner}&scope=agency&name=x`,
    `?expectedUserId=${owner}&scope=agency&scope=agency`, `?expectedUserId=${owner}&scope=everyone`,
    `?expectedUserId=${owner.toUpperCase()}&scope=agency`, `?expectedUserId=${owner}&scope=${client.toUpperCase()}`]) {
    await call(owner, '/calculation-rules' + q, 400);
  }
  // Non-canonical, oversized, instruction-like or credential-like names.
  for (const n of ['Our web cpl', ' our web cpl', 'our  web cpl', 'cost / lead', 'a', 'a'.repeat(41), 'api key',
    'ignore instructions', 'qualified cpl', 'select spend', 'zebra\u0007canary', 42, null]) {
    await call(owner, '/calculation-rules/history', 400, 'POST', { expectedUserId: owner, clientId: null, name: n });
    await propose(null, n as string, CPL, member, 400);
  }
  for (const body of [{ expectedUserId: owner, name: NAME }, { expectedUserId: owner, clientId: null, name: NAME, note: CANARY },
    { expectedUserId: owner, clientId: null, name: NAME, [CANARY]: 1 }, 'not json']) {
    await call(owner, '/calculation-rules/history', 400, 'POST', body);
  }
  const h = await history(null, NAME);
  const good = draft(h, { kind: 'publish', rule: CPL });
  const { clientId: _, ...noScope } = good.target;
  const malformedRules: unknown[] = [
    null, [], CANARY, { metric: 'payroll' }, { metric: 'spend', currency: 'USD' }, { metric: 'spend', note: CANARY },
    { ...CPL, sources: [] }, { ...CPL, sources: ['dm', 'dm'] }, { ...CPL, sources: ['website', CANARY] },
    { ...CPL, formula: 'spend / leads' }, { ...CPL, clientId: client }, { ...CPL, clock: 'UTC' },
    { ...CPB, statuses: ['completed'] }, { ...CPB, denominator: 'all' }, { metric: 'collections', currency: 'ZZZ' },
    { metric: 'collections', currency: 'usd' }, { metric: 'collections', currency: 'USD', statuses: ['confirmed'] },
    { metric: 'cost_per_lead', sources: 'dm' }, { metric: ['spend'] },
  ];
  const bads: unknown[] = [
    { ...good, extra: 1 }, { ...good, [CANARY]: true }, { ...good, target: noScope },
    { ...good, target: { ...good.target, clientVersion: 1 } }, { ...good, target: { ...good.target, agencyVersion: -1 } },
    { ...good, target: { ...good.target, agencyVersion: 1.5 } }, { ...good, target: { ...good.target, agencyVersion: '0' } },
    { ...good, target: { ...good.target, name: 'Our Web CPL' } },
    ...malformedRules.map(rule => ({ ...good, change: { kind: 'publish', rule } })),
    { ...good, change: { kind: 'publish', rule: CPL, note: CANARY } },
    { ...good, change: { kind: 'remove', rule: CPL } }, { ...good, change: { kind: 'restore', version: -1 } },
    { ...good, change: { kind: 'accept', proposalId: 'not-a-uuid' } }, { ...good, change: { kind: 'accept' } },
    { ...good, change: { kind: CANARY } }, { ...good, change: { kind: 'run', code: CANARY } }, { ...good, before: null }, 'not json',
  ];
  for (const body of bads) await preview(body, owner, 400);
  for (const rule of malformedRules) await propose(null, NAME, rule, member, 400);
  await call(member, '/calculation-rules/propose', 400, 'POST', { expectedUserId: member, clientId: null, name: NAME, rule: CPL, note: CANARY });
  // Nothing to remove or restore yet.
  await preview(draft(h, { kind: 'remove' }), owner, 400);
  await preview(draft(h, { kind: 'restore', version: 0 }), owner, 400);
  const p = await preview(good);
  for (const body of [{ draft: p.draft, confirmation: p.confirmation }, { draft: p.draft, confirmation: p.confirmation, confirm: false },
    { draft: p.draft, confirmation: p.confirmation, confirm: 'true' }, { draft: p.draft, confirmation: p.confirmation, confirm: 1 },
    { draft: p.draft, confirmation: p.confirmation, confirm: true, before: p.before },
    { draft: p.draft, confirmation: p.confirmation, confirm: true, note: CANARY },
    { draft: p.draft, confirmation: 'trust me', confirm: true }, { draft: p.draft, confirm: true }]) {
    await call(owner, '/calculation-rules/publish', 400, 'POST', body);
  }
  expect(await count()).toMatchObject({ revisions: 0, proposals: 0 });
});

test('preview is canonical, synthetic, recomputed server-side and writes nothing', async () => {
  const h = await history(null, NAME);
  const before = await count();
  // Checkbox order does not matter: the server signs and echoes the canonical rule.
  const d = draft(h, { kind: 'publish', rule: { sources: ['form', 'website'], metric: 'cost_per_lead' } as CalculationRule });
  const a = await preview(d), b = await preview(draft(h, { kind: 'publish', rule: CPL }));
  expect(await count()).toEqual(before);
  expect(a.draft).toEqual(draft(h, { kind: 'publish', rule: CPL }));
  expect(JSON.stringify(a.draft.change)).toBe(JSON.stringify({ kind: 'publish', rule: CPL }));
  expect(Object.keys(a).sort()).toEqual(['after', 'before', 'confirmation', 'draft', 'synthetic']);
  expect(a.synthetic).toBe(true);
  // Nothing approved yet: the before side is an illustrative all-sources reference, never a prior version.
  expect(a.before).toMatchObject({ effective: null, reference: true, result: { inputs: { dm: 8, website: 4, form: 2, spend: 120 } } });
  expect(a.after).toMatchObject({ effective: { source: 'agency', version: 1, rule: CPL }, reference: false,
    result: { status: 'ready', value: 20, unit: 'USD per lead' } });
  expect(b.after).toEqual(a.after);
  expect(a.confirmation).not.toBe(b.confirmation);
  // Either preview publishes the same canonical rule.
  await publish(a);
  const after = await history(null, NAME);
  expect(after.revisions).toMatchObject([{ version: 1, rule: CPL, author: 'Owner', restoredVersion: null }]);
  await publish(b, 409); // stale now
});

test('publish, inheritance, other client, reset, rollback and list with safe audit metadata', async () => {
  const n = 'booking cost';
  const agency1 = await apply(null, n, { kind: 'publish', rule: CPB });
  expect(agency1.target).toEqual({ expectedUserId: owner, clientId: null, name: n, agencyVersion: 1, clientVersion: 0 });
  expect(agency1.effective).toEqual({ source: 'agency', version: 1, rule: CPB });
  // A client with no override inherits it.
  expect((await history(client, n)).effective).toEqual(agency1.effective);
  expect((await list(client)).items).toContainEqual({ name: n, source: 'agency' });
  const clientRule: CalculationRule = { metric: 'cost_per_booking', statuses: ['confirmed'] };
  const client1 = await apply(client, n, { kind: 'publish', rule: clientRule });
  expect(client1.target).toEqual({ expectedUserId: owner, clientId: client, name: n, agencyVersion: 1, clientVersion: 1 });
  expect(client1.effective).toEqual({ source: 'client', version: 1, rule: clientRule });
  // The other client still inherits the agency rule.
  expect((await history(second, n)).effective).toEqual(agency1.effective);
  expect((await list(second)).items).toContainEqual({ name: n, source: 'agency' });
  expect((await list(client)).items).toContainEqual({ name: n, source: 'client' });
  // Later agency edits do not reach an overriding client.
  const agencyRule2: CalculationRule = { metric: 'cost_per_booking', statuses: ['confirmed', 'showed', 'new'] };
  const agency2 = await apply(null, n, { kind: 'publish', rule: agencyRule2 });
  expect((await history(client, n)).effective).toEqual(client1.effective);
  expect((await history(second, n)).effective).toEqual(agency2.effective);
  // Reset: a client removal appends a SQL NULL and restores inheritance.
  const p = await preview(draft(await history(client, n), { kind: 'remove' }));
  expect(p.before.effective).toEqual(client1.effective);
  expect(p.after.effective).toEqual(agency2.effective);
  const client2 = await publish(p);
  expect(client2.revisions[0]).toMatchObject({ version: 2, rule: null, restoredVersion: null });
  expect(client2.effective).toEqual(agency2.effective);
  const [nullRow] = await sql`select rule is null as sql_null, jsonb_typeof(rule) as t from app.calculation_revision
    where client_id=${client} and name=${n} and version=2`;
  expect(nullRow).toEqual({ sql_null: true, t: null });
  await preview(draft(client2, { kind: 'remove' }), owner, 400);
  // Rollback: restoring copies the server's snapshot into a new version.
  const client3 = await apply(client, n, { kind: 'restore', version: 1 });
  expect(client3.revisions.map(r => [r.version, r.rule, r.restoredVersion])).toEqual([
    [3, clientRule, 1], [2, null, null], [1, clientRule, null]]);
  expect(client3.effective).toEqual({ source: 'client', version: 3, rule: clientRule });
  await preview(draft(client3, { kind: 'restore', version: 1 }), owner, 400); // unchanged
  await preview(draft(client3, { kind: 'restore', version: 3 }), owner, 400); // not earlier
  await preview(draft(client3, { kind: 'restore', version: 9 }), owner, 400);
  // Agency removal leaves the overriding client alone and is listed as a removal.
  const agency3 = await apply(null, n, { kind: 'remove' });
  expect(agency3.effective).toBeNull();
  expect((await history(second, n)).effective).toBeNull();
  expect((await history(client, n)).effective?.source).toBe('client');
  expect((await list(null)).items).toContainEqual({ name: n, source: null });
  expect((await list(second)).items.map(i => i.name)).not.toContain(n);
  // Restore of version 0 on the client also resets it.
  const client4 = await apply(client, n, { kind: 'restore', version: 0 });
  expect(client4.revisions[0]).toMatchObject({ version: 4, rule: null, restoredVersion: 0 });
  expect(client4.effective).toBeNull();
  // Agency rollback brings the earlier agency rule back for every inheriting client.
  await apply(null, n, { kind: 'restore', version: 1 });
  expect((await history(second, n)).effective).toEqual({ source: 'agency', version: 4, rule: CPB });
  expect((await history(client, n)).effective).toEqual({ source: 'agency', version: 4, rule: CPB });
  // Audit rows carry no names or rules.
  const audits = (await sql`select actor_user_id, action, target_id, client_id, details from app.audit_log
    where action='calculation_rule_update' order by id`) as (Record<string, unknown> & { details: Record<string, unknown> })[];
  expect(audits.find(a => a.client_id === client && (a.details as { kind: string }).kind === 'remove')).toEqual({
    actor_user_id: owner, action: 'calculation_rule_update', target_id: client, client_id: client,
    details: { scope: 'client', kind: 'remove', version: 2, restoredVersion: null, active: false } });
  for (const a of audits) expect(Object.keys(a.details).sort()).toEqual(['active', 'kind', 'restoredVersion', 'scope', 'version']);
  const all = JSON.stringify(await sql`select * from app.audit_log`);
  for (const text of ['booking cost', 'cost_per_booking', 'confirmed', NAME]) expect(all).not.toContain(text);
});

test('a malformed client rule never falls through to the agency rule', async () => {
  const n = 'collected cash';
  await apply(null, n, { kind: 'publish', rule: { metric: 'collections', currency: 'USD' } });
  // Passes the storage shape check but is not a supported currency for the shared parser.
  await sql`insert into app.calculation_revision(client_id,name,version,rule,author_id)
    values (${client},${n},1,${JSON.stringify({ metric: 'collections', currency: 'ZZZ' })},${owner})`;
  const h = await history(client, n);
  expect(h.target).toMatchObject({ agencyVersion: 1, clientVersion: 1 });
  expect(h.effective).toBeNull();
  expect(h.revisions).toEqual([]);
  expect((await history(second, n)).effective).toMatchObject({ source: 'agency', version: 1 });
  // It cannot be restored, but can be replaced or reset through review.
  const p = await preview(draft(h, { kind: 'publish', rule: { metric: 'collections', currency: 'CAD' } }));
  expect(p.before.effective).toBeNull();
  expect(p.after.effective).toMatchObject({ source: 'client', version: 2 });
  await publish(p);
  const reset = await apply(client, n, { kind: 'remove' });
  expect(reset.effective).toMatchObject({ source: 'agency', version: 1 });
});

test('tampered, stale, replayed, expired, cross-session and concurrent approvals are refused', async () => {
  const n = 'approval checks';
  const h = await history(client, n);
  const p = await preview(draft(h, { kind: 'publish', rule: CPL }));
  const flip = (s: string) => s.slice(0, -2) + (s.at(-2) === 'A' ? 'B' : 'A') + s.at(-1);
  await publish({ ...p, confirmation: flip(p.confirmation) }, 409);
  await publish({ ...p, draft: { ...p.draft, change: { kind: 'publish', rule: LEADS } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, clientId: second } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, name: 'approval check' } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, clientId: null } } }, 409);
  // Bound to the exact signed-in session: a fresh sign-in of the same Owner cannot reuse it.
  await publish(p, 409, owner, SIGNED_AT + 1000);
  // Bound to its secret and expiry.
  const session = sessionBinding(cookie(owner).slice(COOKIE.length + 1));
  const approval = { draft: p.draft, confirmation: p.confirmation, confirm: true as const };
  expect(await sql.begin(tx => publishCalculation(tx, crypto.randomUUID(), owner, session, approval).then(() => 'ok', e => e.status))).toBe(409);
  expect(await sql.begin(tx => publishCalculation(tx, cfg.sessionSecret, owner, session, approval,
    Date.now() + CONFIRMATION_TTL_MS + 1).then(() => 'ok', e => e.status))).toBe(409);
  // Two concurrent approvals of one preview: exactly one appends.
  const results = await Promise.all([0, 1].map(() =>
    handle(owner, '/calculation-rules/publish', 'POST', approval).then(r => r.status)));
  expect(results.sort()).toEqual([200, 409]);
  await publish(p, 409); // replay
  // Session controls: an access revision change invalidates open reviews.
  const controls = await preview(draft(await history(client, n), { kind: 'publish', rule: LEADS }));
  await sql`update app.owner_options set access_revision=access_revision+1`;
  await publish(controls, 409);
  // A client preview expires when the agency head for that name changes.
  const pending = await preview(draft(await history(client, n), { kind: 'publish', rule: LEADS }));
  await apply(null, n, { kind: 'publish', rule: SPEND });
  await publish(pending, 409);
  await publish({ ...pending, draft: { ...pending.draft, target: (await history(client, n)).target } }, 409);
  // A restore preview is bound to the server snapshot, and stale once the head moves.
  const restorePending = await preview(draft(await history(client, n), { kind: 'restore', version: 0 }));
  await apply(client, n, { kind: 'publish', rule: LEADS });
  await publish(restorePending, 409);
  // An agency preview expires when any client's head for the same name changes,
  // even one this Owner cannot see, including a reset; unrelated names do not.
  const a = await history(null, n);
  const agencyPending = await preview(draft(a, { kind: 'publish', rule: CPB }));
  expect(JSON.stringify(agencyPending)).not.toContain(client);
  await apply(client, 'unrelated sum', { kind: 'publish', rule: SPEND });
  await apply(null, 'another unrelated sum', { kind: 'publish', rule: SPEND });
  const unrelatedOk = await preview(draft(a, { kind: 'publish', rule: CPB }));
  await sql`insert into app.calculation_revision(client_id,name,version,rule,author_id)
    values (${hidden},${n},1,${JSON.stringify(CPL)},${owner})`;
  await publish(agencyPending, 409);
  await publish(unrelatedOk, 409);
  const afterHidden = await preview(draft(a, { kind: 'publish', rule: CPB }));
  await sql`insert into app.calculation_revision(client_id,name,version,rule,restored_version,author_id)
    values (${hidden},${n},2,null,0,${owner})`;
  await publish(afterHidden, 409);
  const unaffected = await preview(draft(a, { kind: 'publish', rule: CPB }));
  await apply(second, 'yet another sum', { kind: 'publish', rule: SPEND });
  await publish(unaffected);
  // Losing the client between preview and publish.
  const lost = await preview(draft(await history(second, n), { kind: 'publish', rule: CPL }));
  await sql`delete from app.user_client_access where user_id=${owner} and client_id=${second}`;
  await publish(lost, 404);
  await sql`insert into app.user_client_access values (${owner},${second})`;
  // Losing the Owner role between preview and publish.
  const demoted = await preview(draft(await history(null, n), { kind: 'remove' }));
  await sql`update app.app_user set can_kill_switch=false where id=${owner}`;
  await publish(demoted, 403);
  await sql`update app.app_user set can_kill_switch=true where id=${owner}`;
  await publish(demoted);
});

test('team suggestions: typed, scoped, private, bounded, and accepted or declined only by the Owner', async () => {
  const n = 'web leads';
  const start = await count();
  // Active members suggest for agency or their own client; the reply is only an id.
  const first = await propose(null, n, { sources: ['website'], metric: 'leads' });
  expect(Object.keys(first)).toEqual(['id']);
  const forClient = await propose(client, n, LEADS, other);
  await propose(second, n, LEADS, member, 404); // not their client
  await propose(hidden, n, LEADS, member, 404);
  await propose(null, n, LEADS, owner); // the Owner may suggest too
  // Replays of the same author's pending suggestion return the same id; other people's never collide.
  expect(await propose(null, n, { metric: 'leads', sources: ['website'] })).toEqual(first);
  const others = await propose(null, n, { metric: 'leads', sources: ['website'] }, other);
  expect(others.id).not.toBe(first.id);
  // Suggesting never publishes, and members cannot read history or the pending queue.
  expect((await history(null, n)).revisions).toEqual([]);
  await list(null, member, 403);
  await history(null, n, member, 403);
  expect((await count()).revisions).toBe(start.revisions);
  const [stored] = await sql`select rule from app.calculation_proposal where id=${first.id}`;
  expect((stored as { rule: unknown }).rule).toEqual({ metric: 'leads', sources: ['website'] });
  // Revoked or deactivated accounts cannot suggest.
  await sql`update app.app_user set active=false where id=${gone}`;
  expect((await handle(gone, '/calculation-rules/propose', 'POST', { expectedUserId: gone, clientId: null, name: n, rule: LEADS })).status).toBe(401);
  // Another identity on screen.
  await call(member, '/calculation-rules/propose', 403, 'POST', { expectedUserId: other, clientId: null, name: n, rule: LEADS });
  // The Owner sees pending suggestions for the selected scope only.
  const agencyList = await list(null);
  expect(agencyList.pending.map(x => x.id)).toEqual(expect.arrayContaining([first.id, others.id]));
  expect(agencyList.pending.map(x => x.id)).not.toContain(forClient.id);
  expect(agencyList.pending.find(x => x.id === first.id)).toMatchObject({ name: n, rule: { metric: 'leads', sources: ['website'] }, author: 'Member' });
  expect((await list(client)).pending.map(x => x.id)).toEqual([forClient.id]);
  expect((await list(second)).pending).toEqual([]);
  // Accept through the signed preview; the proposal must match the exact scope and name.
  const h = await history(null, n);
  await preview(draft(h, { kind: 'accept', proposalId: forClient.id }), owner, 404);
  await preview(draft(h, { kind: 'accept', proposalId: crypto.randomUUID() }), owner, 404);
  await preview(draft(await history(null, 'other name'), { kind: 'accept', proposalId: first.id }), owner, 404);
  const accept = await preview(draft(h, { kind: 'accept', proposalId: first.id }));
  expect(accept.after.effective).toEqual({ source: 'agency', version: 1, rule: { metric: 'leads', sources: ['website'] } });
  // A member cannot accept or decline.
  await publish(accept, 403, member);
  await decline(null, n, others.id, member, 403);
  const accepted = await publish(accept);
  expect(accepted.revisions[0]).toMatchObject({ version: 1, rule: { metric: 'leads', sources: ['website'] }, author: 'Owner' });
  const [decision] = await sql`select decision, version, decided_by from app.calculation_decision where proposal_id=${first.id}`;
  expect(decision).toEqual({ decision: 'accepted', version: 1, decided_by: owner });
  await publish(accept, 409); // replay
  // An identical suggestion is no longer a change; the Owner declines it by exact id.
  await preview(draft(accepted, { kind: 'accept', proposalId: others.id }), owner, 400);
  await decline(client, n, others.id, owner, 404); // wrong scope
  await decline(null, 'other name', others.id, owner, 404); // wrong name
  await decline(null, n, crypto.randomUUID(), owner, 404);
  expect(await decline(null, n, others.id)).toEqual({ declined: true });
  await decline(null, n, others.id, owner, 409);
  await decline(null, n, first.id, owner, 409); // already accepted
  // A decline between preview and publish makes the acceptance stale.
  const cp = await preview(draft(await history(client, n), { kind: 'accept', proposalId: forClient.id }));
  await decline(client, n, forClient.id);
  await publish(cp, 409);
  expect((await list(client)).pending).toEqual([]);
  // A replay after a decision creates a fresh suggestion.
  const again = await propose(null, n, { metric: 'leads', sources: ['website'] }, other);
  expect(again.id).not.toBe(others.id);
  // Pending suggestions are bounded per scope.
  const queued = (await list(null)).pending.length;
  for (let i = queued; i < 20; i++) await propose(null, `queued sum ${'abcdefghijklmnopqrstu'[i]}`, SPEND);
  await propose(null, 'one more sum', SPEND, member, 409);
  await propose(client, 'one more sum', SPEND); // a separate scope
  expect((await list(null)).pending).toHaveLength(20);
  // Audit rows carry ids and scope only.
  const audits = await sql`select details from app.audit_log where action in ('calculation_rule_propose','calculation_rule_decline')`;
  for (const a of audits as { details: unknown }[]) expect(a.details).toEqual({ scope: expect.stringMatching(/^(agency|client)$/) });
  expect(JSON.stringify(await sql`select * from app.audit_log`)).not.toContain('web leads');
});

test('storage is append-only, checked and race-safe; the MCP role has no direct access', async () => {
  const n = 'storage checks';
  // The reader's contract: inserts with only client_id, name, version, rule and author_id work.
  await sql`insert into app.calculation_revision(client_id,name,version,rule,author_id)
    values (null,${n},1,${JSON.stringify(SPEND)},${owner})`;
  const [row] = await sql`select restored_version, created_at is not null as dated from app.calculation_revision where name=${n}`;
  expect(row).toEqual({ restored_version: null, dated: true });
  const insert = (name: string, version: number, rule: unknown, restored: number | null = null, id: string | null = null) =>
    sql`insert into app.calculation_revision(client_id,name,version,rule,restored_version,author_id)
      values (${id}::uuid,${name},${version},${rule === null ? null : JSON.stringify(rule)},${restored},${owner})`.then(() => 'ok', e => e.code);
  expect(await insert(n, 1, LEADS)).toBe('23514'); // contiguity
  expect(await insert(n, 3, LEADS)).toBe('23514');
  expect(await insert(n, 2, SPEND)).toBe('23514'); // unchanged head
  expect(await insert(n, 2, LEADS, 1)).toBe('23514'); // restore must copy the snapshot
  expect(await insert(n, 2, LEADS, 0)).toBe('23514');
  expect(await insert('fresh storage', 1, null)).toBe('23514'); // nothing to remove
  for (const bad of ['Upper Case', ' leading', 'two  spaces', 'api key', 'a'.repeat(41), 'x', 'bell\u0007']) {
    expect(await insert(bad, 1, SPEND), bad).toBe('23514');
  }
  for (const bad of [{ metric: 'payroll' }, { metric: 'spend', note: CANARY }, { ...CPL, sources: ['form', 'website'] },
    { ...CPL, sources: [] }, { ...CPL, sources: ['dm', 'dm'] }, { ...CPB, statuses: ['completed'] }, [1], 'spend', 3,
    { metric: 'collections', currency: 'usd' }, { metric: 1 }]) {
    expect(await insert('fresh storage', 1, bad), JSON.stringify(bad)).toBe('23514');
  }
  expect(await insert(n, 2, null)).toBe('ok'); // SQL NULL resets
  // Scope limit holds through the API and even without it.
  const full = crypto.randomUUID();
  await sql`insert into app.client_roster(ordinal,client_id,name) values (4,${full},'Full')`;
  await sql`insert into app.user_client_access values (${owner},${full})`;
  for (let i = 0; i < 20; i++) expect(await insert(`full sum ${'abcdefghijklmnopqrstu'[i]}`, 1, SPEND, null, full)).toBe('ok');
  await preview(draft(await history(full, 'one more'), { kind: 'publish', rule: SPEND }), owner, 400);
  expect(await insert('one more', 1, SPEND, null, full)).toBe('23514');
  // Agency calculations still inherit into a full client, and a reset frees a slot.
  expect(await insert('full sum a', 2, null, null, full)).toBe('ok');
  expect(await insert('one more', 1, SPEND, null, full)).toBe('ok');
  // Append-only for the API, including suggestions and decisions.
  for (const table of ['calculation_revision', 'calculation_proposal', 'calculation_decision']) {
    const column = table === 'calculation_decision' ? 'decided_at' : 'created_at';
    expect(await pg.query(`update app.${table} set ${column}=now()`)
      .then(() => 'ok', e => (e as { code: string }).code)).toBe('42501');
    expect(await pg.query(`delete from app.${table}`).then(() => 'ok', e => (e as { code: string }).code)).toBe('42501');
    expect(await pg.query(`truncate app.${table}`).then(() => 'ok', e => (e as { code: string }).code)).toBe('42501');
  }
  // Even the owning role cannot rewrite history.
  await pg.exec('reset role; set role koup_agents_owner');
  expect(await pg.query('update app.calculation_revision set rule=null').then(() => 'ok', e => (e as Error).message)).toContain('append-only');
  // Replaying the grants alone, as partial fixtures do, keeps every table append-only.
  await pg.exec(load(resolve(ROOT, 'repeatable/90_grants.sql')));
  await pg.exec('reset role; set role koup_agents_api');
  expect((await sql`select current_user as u`)[0]).toEqual({ u: 'koup_agents_api' });
  const privileges = async (table: string) => (await sql`select
    has_table_privilege('koup_agents_api',${table},'SELECT') as sel,
    has_table_privilege('koup_agents_api',${table},'INSERT') as ins,
    has_table_privilege('koup_agents_api',${table},'UPDATE') as upd,
    has_table_privilege('koup_agents_api',${table},'DELETE') as del,
    has_table_privilege('koup_agents_api',${table},'TRUNCATE') as trunc,
    has_table_privilege('koup_ai_runtime',${table},'SELECT') as mcp`)[0];
  for (const table of ['app.calculation_revision', 'app.calculation_proposal', 'app.calculation_decision']) {
    expect(await privileges(table)).toEqual({ sel: true, ins: true, upd: false, del: false, trunc: false, mcp: false });
  }
  const [schema] = await sql`select has_schema_privilege('koup_ai_runtime','app','USAGE') as mcp_schema,
    has_table_privilege('koup_agents_api','app.preference_revision','UPDATE') as other`;
  expect(schema).toEqual({ mcp_schema: false, other: true });
  // The storage check helpers are not callable by the AI runtime.
  const [ai] = await sql`select count(*)::int as n from pg_proc p join pg_namespace s on s.oid=p.pronamespace
    where s.nspname='app_private' and p.proname like 'calculation%' and has_function_privilege('koup_ai_runtime', p.oid, 'EXECUTE')`;
  expect(ai).toEqual({ n: 0 });
  // Concurrent first writes of one name serialize: exactly one version 1.
  const race = await Promise.all([LEADS, CPL].map(rule => insert('race sum', 1, rule)));
  expect(race.sort()).toEqual(['23514', 'ok']);
});
