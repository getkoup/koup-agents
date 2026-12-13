import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import {
  workflowMatches, workflowPhrase,
  type WorkflowDraft, type WorkflowHistory, type WorkflowList, type WorkflowPreview,
} from '@koup-agents/contracts';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import { CONFIRMATION_TTL_MS, publishWorkflow } from '../src/chat-workflows.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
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
// Free text that must never appear in URLs, audit rows, logs or error bodies.
const SECRET_TEXT = 'zebra-canary-instructions';
const SECRET_PHRASE = 'how did the zebra canary do';
let restore: () => void;
const logged: string[] = [];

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
  const out = spyOn(console, 'log').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  const err = spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  restore = () => { pool.mockRestore(); out.mockRestore(); err.mockRestore(); };
}, 30000);
afterAll(async () => {
  restore?.();
  expect(logged.join('\n')).not.toContain('zebra');
  await pg.close();
});

const handle = (actor: string, path: string, method = 'GET', body?: unknown) => app.handle(new Request(origin + '/api' + path, {
  method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, actor), 'content-type': 'application/json' },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
}), { requestIP: () => null, timeout() {} });
async function call<T = unknown>(actor: string, path: string, status = 200, method = 'GET', body?: unknown) {
  expect(path).not.toContain('zebra');
  const res = await handle(actor, path, method, body);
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
  call<WorkflowList>(actor, `/chat-workflows?expectedUserId=${actor}&scope=${scope(id)}`, status);
const history = (id: string | null, phrase: string, actor = owner, status = 200) =>
  call<WorkflowHistory>(actor, '/chat-workflows/history', status, 'POST', { expectedUserId: actor, clientId: id, phrase });
const draft = (h: WorkflowHistory, change: WorkflowDraft['change']): WorkflowDraft => ({ target: h.target, change });
const preview = (d: unknown, actor: string = owner, status = 200) => call<WorkflowPreview>(actor, '/chat-workflows/preview', status, 'POST', d);
const publish = (p: Pick<WorkflowPreview, 'draft' | 'confirmation'>, status = 200, actor: string = owner) =>
  call<WorkflowHistory>(actor, '/chat-workflows/publish', status, 'POST', { draft: p.draft, confirmation: p.confirmation, confirm: true });
async function apply(id: string | null, phrase: string, change: WorkflowDraft['change']) {
  return publish(await preview(draft(await history(id, phrase), change)));
}
const count = async () => {
  const [r] = await sql`select (select count(*) from app.chat_workflow_revision)::int as revisions,
    (select count(*) from app.audit_log)::int as audits`;
  return r as { revisions: number; audits: number };
};
const WEEKLY = 'weekly bookings summary';

test('nothing is published by default, and only the current Owner may manage workflows', async () => {
  expect(await list(null)).toEqual({ items: [] });
  expect(await list(client)).toEqual({ items: [] });
  const agency = await history(null, WEEKLY);
  expect(agency).toEqual({ target: { expectedUserId: owner, clientId: null, phrase: WEEKLY, agencyVersion: 0, clientVersion: 0 },
    effective: null, revisions: [] });
  expect((await history(client, WEEKLY)).target).toEqual({ expectedUserId: owner, clientId: client, phrase: WEEKLY, agencyVersion: 0, clientVersion: 0 });
  const change = { kind: 'publish', instructions: 'Lead with booking value.' } as const;
  // Admin, member, an Owner role without the kill switch, and a kill-switch holder without the Owner role.
  for (const actor of [admin, member, legacyOwner, holder]) {
    await list(null, actor, 403);
    await history(null, WEEKLY, actor, 403);
    await preview(draft({ ...agency, target: { ...agency.target, expectedUserId: actor } }, change), actor, 403);
  }
  // Another identity on screen, an unassigned or unknown client.
  await call(owner, `/chat-workflows?expectedUserId=${admin}&scope=agency`, 403);
  await call(owner, '/chat-workflows/history', 403, 'POST', { expectedUserId: admin, clientId: null, phrase: WEEKLY });
  await list(hidden, owner, 404);
  await list(crypto.randomUUID(), owner, 404);
  await history(hidden, WEEKLY, owner, 404);
  await preview(draft({ ...agency, target: { ...agency.target, clientId: hidden } }, change), owner, 404);
  // A view-as session never reaches these routes, even as a GET or a history read.
  const previewId = crypto.randomUUID();
  await sql`insert into app.support_preview(owner_id,user_id,id) values (${owner},${member},${previewId})`;
  const viewAs = `${owner}:${member}:${previewId}`;
  expect((await handle(viewAs, `/chat-workflows?expectedUserId=${owner}&scope=agency`)).status).toBe(403);
  expect((await handle(viewAs, '/chat-workflows/history', 'POST', { expectedUserId: owner, clientId: null, phrase: WEEKLY })).status).toBe(403);
  const p = await preview(draft(agency, change));
  for (const actor of [member, admin, holder, legacyOwner, viewAs]) {
    await preview(draft(agency, change), actor, 403);
    await publish(p, 403, actor);
  }
  expect((await count()).revisions).toBe(0);
  await sql`delete from app.support_preview where owner_id=${owner}`;
  const anon = await app.handle(new Request(origin + '/api/chat-workflows?scope=agency'), { requestIP: () => null, timeout() {} });
  expect(anon.status).toBe(401);
});

test('strict inputs: canonical phrases, bounded plain instructions, no extra fields and no echoed text', async () => {
  for (const q of ['', `?expectedUserId=${owner}`, '?scope=agency', `?expectedUserId=${owner}&scope=agency&phrase=x`,
    `?expectedUserId=${owner}&scope=agency&scope=agency`, `?expectedUserId=${owner}&scope=everyone`,
    `?expectedUserId=${owner.toUpperCase()}&scope=agency`, `?expectedUserId=${owner}&scope=${client.toUpperCase()}`]) {
    await call(owner, '/chat-workflows' + q, 400);
  }
  // Non-canonical, oversized, command-like or hidden-character phrases.
  for (const phrase of ['Weekly bookings summary', 'weekly bookings summary?', ' weekly bookings summary', 'weekly  bookings',
    '/weekly', '...', '', 'a'.repeat(121), 'weekly​bookings', 'weekly\u0007bookings', 'weekly \ud800 bookings', 42, null]) {
    await call(owner, '/chat-workflows/history', 400, 'POST', { expectedUserId: owner, clientId: null, phrase });
  }
  expect(workflowPhrase('a'.repeat(120))).toBe('a'.repeat(120));
  await history(null, 'a'.repeat(120));
  for (const body of [{ expectedUserId: owner, phrase: WEEKLY }, { expectedUserId: owner, clientId: null, phrase: WEEKLY, example: SECRET_TEXT },
    { expectedUserId: owner, clientId: null, phrase: WEEKLY, [SECRET_TEXT]: 1 }, 'not json']) {
    await call(owner, '/chat-workflows/history', 400, 'POST', body);
  }
  const h = await history(null, WEEKLY);
  const good = draft(h, { kind: 'publish', instructions: 'Lead with booking value.' });
  const { clientId: _, ...noScope } = good.target;
  const bads: unknown[] = [
    { ...good, extra: 1 },
    { ...good, [SECRET_TEXT]: true },
    { ...good, target: noScope },
    { ...good, target: { ...good.target, clientVersion: 1 } },
    { ...good, target: { ...good.target, agencyVersion: -1 } },
    { ...good, target: { ...good.target, agencyVersion: 1.5 } },
    { ...good, target: { ...good.target, agencyVersion: '0' } },
    { ...good, target: { ...good.target, phrase: 'Weekly Bookings Summary' } },
    { ...good, change: { kind: 'publish', instructions: '' } },
    { ...good, change: { kind: 'publish', instructions: '   ' } },
    { ...good, change: { kind: 'publish', instructions: ' ' + SECRET_TEXT } },
    { ...good, change: { kind: 'publish', instructions: SECRET_TEXT + '\n' } },
    { ...good, change: { kind: 'publish', instructions: 'a'.repeat(1201) } },
    { ...good, change: { kind: 'publish', instructions: `one\r\ntwo ${SECRET_TEXT}` } },
    { ...good, change: { kind: 'publish', instructions: `tab\there ${SECRET_TEXT}` } },
    { ...good, change: { kind: 'publish', instructions: `hidden‮ ${SECRET_TEXT}` } },
    { ...good, change: { kind: 'publish', instructions: 'café' } },
    { ...good, change: { kind: 'publish', instructions: 'ok', example: SECRET_TEXT } },
    { ...good, change: { kind: 'publish', instructions: 'ok', note: SECRET_TEXT } },
    { ...good, change: { kind: 'publish', instructions: { steps: [SECRET_TEXT] } } },
    { ...good, change: { kind: 'remove', instructions: SECRET_TEXT } },
    { ...good, change: { kind: 'restore', version: -1 } },
    { ...good, change: { kind: 'restore', version: 1, instructions: 'x' } },
    { ...good, change: { kind: SECRET_TEXT } },
    { ...good, change: { kind: 'run', code: SECRET_TEXT } },
    { ...good, before: null },
    'not json',
  ];
  for (const body of bads) await preview(body, owner, 400);
  // Exactly 1200 UTF-16 units, with line breaks and non-Latin text, is accepted.
  await preview(draft(h, { kind: 'publish', instructions: ('पहले बुकिंग।\n' + 'x'.repeat(1200)).slice(0, 1199) + 'y' }));
  // Nothing to remove or restore yet.
  await preview(draft(h, { kind: 'remove' }), owner, 400);
  await preview(draft(h, { kind: 'restore', version: 0 }), owner, 400);
  const p = await preview(good);
  for (const body of [{ draft: p.draft, confirmation: p.confirmation }, { draft: p.draft, confirmation: p.confirmation, confirm: false },
    { draft: p.draft, confirmation: p.confirmation, confirm: true, before: p.before },
    { draft: p.draft, confirmation: p.confirmation, confirm: true, note: SECRET_TEXT },
    { draft: p.draft, confirmation: 'trust me', confirm: true }, { draft: p.draft, confirm: true }]) {
    await call(owner, '/chat-workflows/publish', 400, 'POST', body);
  }
  expect((await count()).revisions).toBe(0);
});

test('preview is exact, recomputed server-side and writes nothing; examples match locally', async () => {
  const h = await history(null, WEEKLY);
  const before = await count();
  const d = draft(h, { kind: 'publish', instructions: 'Lead with booking value.\nThen list collections.' });
  const a = await preview(d), b = await preview(d);
  expect(await count()).toEqual(before);
  expect(a.draft).toEqual(d);
  expect(Object.keys(a).sort()).toEqual(['after', 'before', 'confirmation', 'draft']);
  expect(a.before).toBeNull();
  expect(a.after).toEqual({ source: 'agency', version: 1, instructions: 'Lead with booking value.\nThen list collections.' });
  expect(b.after).toEqual(a.after);
  expect(a.confirmation).not.toBe(b.confirmation);
  expect(a.confirmation).not.toContain('Lead');
  // Examples never go to the server; the shared matcher is exact on the whole question.
  expect(workflowMatches(WEEKLY, 'Weekly   bookings SUMMARY?!')).toBe(true);
  expect(workflowMatches(WEEKLY, 'weekly bookings summary for client')).toBe(false);
});

test('publish, inheritance, client removal, restore and list with safe audit metadata', async () => {
  const agency1 = await apply(null, WEEKLY, { kind: 'publish', instructions: 'Agency one.' });
  expect(agency1.target).toEqual({ expectedUserId: owner, clientId: null, phrase: WEEKLY, agencyVersion: 1, clientVersion: 0 });
  expect(agency1.effective).toEqual({ source: 'agency', version: 1, instructions: 'Agency one.' });
  // A client with no override inherits it.
  expect((await history(client, WEEKLY)).effective).toEqual(agency1.effective);
  expect(await list(client)).toEqual({ items: [{ phrase: WEEKLY, source: 'agency' }] });
  const client1 = await apply(client, WEEKLY, { kind: 'publish', instructions: 'Client one.' });
  expect(client1.target).toEqual({ expectedUserId: owner, clientId: client, phrase: WEEKLY, agencyVersion: 1, clientVersion: 1 });
  expect(client1.effective).toEqual({ source: 'client', version: 1, instructions: 'Client one.' });
  expect((await history(second, WEEKLY)).effective).toEqual(agency1.effective);
  expect(await list(client)).toEqual({ items: [{ phrase: WEEKLY, source: 'client' }] });
  // Later agency edits do not reach an overriding client.
  const agency2 = await apply(null, WEEKLY, { kind: 'publish', instructions: 'Agency two.' });
  expect((await history(client, WEEKLY)).effective).toEqual(client1.effective);
  // Removing a client override appends a null and restores inheritance; it is not listed as removed.
  const p = await preview(draft(await history(client, WEEKLY), { kind: 'remove' }));
  expect(p.before).toEqual(client1.effective);
  expect(p.after).toEqual(agency2.effective);
  const client2 = await publish(p);
  expect(client2.revisions[0]).toMatchObject({ version: 2, instructions: null, restoredVersion: null });
  expect(client2.effective).toEqual(agency2.effective);
  expect(await list(client)).toEqual({ items: [{ phrase: WEEKLY, source: 'agency' }] });
  await preview(draft(client2, { kind: 'remove' }), owner, 400);
  // Restoring an earlier version copies the server's snapshot into a new version.
  const client3 = await apply(client, WEEKLY, { kind: 'restore', version: 1 });
  expect(client3.revisions.map(r => [r.version, r.instructions, r.restoredVersion])).toEqual([
    [3, 'Client one.', 1], [2, null, null], [1, 'Client one.', null]]);
  expect(client3.effective).toEqual({ source: 'client', version: 3, instructions: 'Client one.' });
  await preview(draft(client3, { kind: 'restore', version: 1 }), owner, 400); // unchanged
  await preview(draft(client3, { kind: 'restore', version: 3 }), owner, 400); // not earlier
  // Agency removal leaves the overriding client alone and is listed as a recent removal.
  const agency3 = await apply(null, WEEKLY, { kind: 'remove' });
  expect(agency3.effective).toBeNull();
  expect((await history(second, WEEKLY)).effective).toBeNull();
  expect((await history(client, WEEKLY)).effective?.source).toBe('client');
  expect(await list(null)).toEqual({ items: [{ phrase: WEEKLY, source: null }] });
  expect(await list(second)).toEqual({ items: [] });
  // Restore of version 0 on the client also removes the override.
  const client4 = await apply(client, WEEKLY, { kind: 'restore', version: 0 });
  expect(client4.revisions[0]).toMatchObject({ version: 4, instructions: null, restoredVersion: 0 });
  expect(client4.effective).toBeNull();
  expect(await list(client)).toEqual({ items: [{ phrase: WEEKLY, source: null }] });
  // Restoring an agency version brings it back for everyone without an override.
  await apply(null, WEEKLY, { kind: 'restore', version: 2 });
  expect((await history(second, WEEKLY)).effective).toEqual({ source: 'agency', version: 4, instructions: 'Agency two.' });
  // Audit rows carry no phrase or instruction text.
  const audits = (await sql`select actor_user_id, action, target_id, client_id, details from app.audit_log
    where action='chat_workflow_update' order by id`) as (Record<string, unknown> & { details: Record<string, unknown> })[];
  expect(audits).toHaveLength(8);
  expect(audits[3]).toEqual({ actor_user_id: owner, action: 'chat_workflow_update', target_id: client, client_id: client,
    details: { scope: 'client', kind: 'remove', version: 2, restoredVersion: null, active: false } });
  for (const a of audits) expect(Object.keys(a.details).sort()).toEqual(['active', 'kind', 'restoredVersion', 'scope', 'version']);
  const all = JSON.stringify(await sql`select * from app.audit_log`);
  expect(all).not.toContain('weekly');
  expect(all).not.toContain('Agency');
});

test('per-scope active limit, bounded history and removals, and the canary never leaks', async () => {
  const phrases = Array.from({ length: 20 }, (_, i) => `limit question ${String(i).padStart(2, '0')}`);
  for (const phrase of phrases) await apply(second, phrase, { kind: 'publish', instructions: 'Answer briefly.' });
  const full = await history(second, SECRET_PHRASE);
  await preview(draft(full, { kind: 'publish', instructions: SECRET_TEXT }), owner, 400);
  // Agency workflows are a separate scope and still inherit into a full client.
  await apply(null, SECRET_PHRASE, { kind: 'publish', instructions: SECRET_TEXT });
  const inherited = await list(second);
  expect(inherited.items.filter(i => i.source === 'client')).toHaveLength(20);
  expect(inherited.items).toContainEqual({ phrase: SECRET_PHRASE, source: 'agency' });
  // An existing active phrase can still be changed at the limit; a freed slot can be reused.
  await apply(second, phrases[0]!, { kind: 'publish', instructions: 'Answer in detail.' });
  await apply(second, phrases[1]!, { kind: 'remove' });
  await apply(second, SECRET_PHRASE, { kind: 'publish', instructions: SECRET_TEXT + ' client' });
  await preview(draft(await history(second, phrases[1]!), { kind: 'restore', version: 1 }), owner, 400);
  // The database refuses a 21st active row even without the API.
  const direct = await sql`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,author_id)
    values (${second},'one more question',1,'x',${owner})`.then(() => 'ok', e => e.code);
  expect(direct).toBe('23514');
  // Removals listed newest first and capped at 20.
  for (const phrase of phrases.slice(2)) await apply(second, phrase, { kind: 'remove' });
  await apply(second, SECRET_PHRASE, { kind: 'remove' });
  const removed = (await list(second)).items.filter(i => i.source === null);
  expect(removed).toHaveLength(19); // 18 here + phrases[1]; the canary inherits again
  for (let i = 0; i < 3; i++) {
    const phrase = `extra removal ${i}`;
    await apply(second, phrase, { kind: 'publish', instructions: 'Temporary.' });
    await apply(second, phrase, { kind: 'remove' });
  }
  const capped = await list(second);
  expect(capped.items.filter(i => i.source === null)).toHaveLength(20);
  expect(capped.items.filter(i => i.source === null)[0]).toEqual({ phrase: 'extra removal 2', source: null });
  expect(capped.items).toContainEqual({ phrase: SECRET_PHRASE, source: 'agency' });
  // History is bounded to the newest 20 revisions.
  for (let i = 0; i < 22; i++) await apply(null, 'long history', { kind: 'publish', instructions: `Revision ${i}.` });
  const long = await history(null, 'long history');
  expect(long.revisions).toHaveLength(20);
  expect(long.revisions[0]?.version).toBe(22);
  expect(long.target.agencyVersion).toBe(22);
});

test('tampered, stale, replayed, expired and concurrent approvals are refused', async () => {
  const phrase = 'approval checks';
  const h = await history(client, phrase);
  const p = await preview(draft(h, { kind: 'publish', instructions: 'First.' }));
  const flip = (s: string) => s.slice(0, -2) + (s.at(-2) === 'A' ? 'B' : 'A') + s.at(-1);
  await publish({ ...p, confirmation: flip(p.confirmation) }, 409);
  await publish({ ...p, draft: { ...p.draft, change: { kind: 'publish', instructions: 'Second.' } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, clientId: second } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, phrase: 'approval check' } } }, 409);
  await publish({ ...p, draft: { ...p.draft, target: { ...p.draft.target, clientId: null } } }, 409);
  // Bound to its secret and expiry.
  const forged = await sql.begin(tx => publishWorkflow(tx, crypto.randomUUID(), owner,
    { draft: p.draft, confirmation: p.confirmation, confirm: true }).then(() => 'ok', e => e.status));
  expect(forged).toBe(409);
  const expired = await sql.begin(tx => publishWorkflow(tx, cfg.sessionSecret, owner,
    { draft: p.draft, confirmation: p.confirmation, confirm: true }, Date.now() + CONFIRMATION_TTL_MS + 1).then(() => 'ok', e => e.status));
  expect(expired).toBe(409);
  // Two concurrent approvals of one preview: exactly one appends.
  const results = await Promise.all([0, 1].map(() =>
    handle(owner, '/chat-workflows/publish', 'POST', { draft: p.draft, confirmation: p.confirmation, confirm: true }).then(r => r.status)));
  expect(results.sort()).toEqual([200, 409]);
  await publish(p, 409); // replay
  // A client preview expires when the agency head for that phrase changes.
  const pending = await preview(draft(await history(client, phrase), { kind: 'publish', instructions: 'Third.' }));
  await apply(null, phrase, { kind: 'publish', instructions: 'Agency.' });
  await publish(pending, 409);
  await publish({ ...pending, draft: { ...pending.draft, target: (await history(client, phrase)).target } }, 409);
  // A restore preview is bound to the server snapshot, and stale once the head moves.
  const restorePending = await preview(draft(await history(client, phrase), { kind: 'restore', version: 0 }));
  await apply(client, phrase, { kind: 'publish', instructions: 'Fourth.' });
  await publish(restorePending, 409);
  // An agency preview expires when any client's override of the same phrase changes,
  // even for a client this Owner cannot see, but not for unrelated workflows.
  const a = await history(null, phrase);
  const agencyPending = await preview(draft(a, { kind: 'publish', instructions: 'Agency two.' }));
  expect(JSON.stringify(agencyPending)).not.toContain(client);
  await apply(client, 'unrelated question', { kind: 'publish', instructions: 'Unrelated.' });
  await apply(null, 'another unrelated question', { kind: 'publish', instructions: 'Unrelated.' });
  const unrelatedOk = await preview(draft(a, { kind: 'publish', instructions: 'Agency two.' }));
  await sql`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,author_id)
    values (${hidden},${phrase},1,'Hidden override.',${owner})`;
  await publish(agencyPending, 409);
  await publish(unrelatedOk, 409);
  const afterHidden = await preview(draft(a, { kind: 'publish', instructions: 'Agency two.' }));
  await sql`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,restored_version,author_id)
    values (${hidden},${phrase},2,null,0,${owner})`;
  await publish(afterHidden, 409); // a reset still advances the reviewed client head
  const unaffected = await preview(draft(a, { kind: 'publish', instructions: 'Agency two.' }));
  await apply(second, 'yet another question', { kind: 'publish', instructions: 'Unrelated.' });
  await publish(unaffected);
  // Losing the client between preview and publish.
  const s = await history(second, phrase);
  const lost = await preview(draft(s, { kind: 'publish', instructions: 'Lost.' }));
  await sql`delete from app.user_client_access where user_id=${owner} and client_id=${second}`;
  await publish(lost, 404);
  await sql`insert into app.user_client_access values (${owner},${second})`;
  // Losing the Owner role between preview and publish.
  const demoted = await preview(draft(await history(null, phrase), { kind: 'remove' }));
  await sql`update app.app_user set can_kill_switch=false where id=${owner}`;
  await publish(demoted, 403);
  await sql`update app.app_user set can_kill_switch=true where id=${owner}`;
  await publish(demoted);
});

test('storage is append-only, versions are contiguous, text is bounded and no new runtime permissions exist', async () => {
  const phrase = 'storage checks';
  await apply(null, phrase, { kind: 'publish', instructions: 'Stored.' });
  const insert = (p: string, version: number, instructions: string | null, restored: number | null = null, id: string | null = null) =>
    sql`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,restored_version,author_id)
      values (${id}::uuid,${p},${version},${instructions},${restored},${owner})`.then(() => 'ok', e => e.code);
  expect(await insert(phrase, 1, 'Again.')).toBe('23514'); // the contiguity check runs before the unique key
  expect(await insert(phrase, 3, 'Skipped.')).toBe('23514');
  expect(await insert(phrase, 2, 'Stored.')).toBe('23514'); // unchanged head
  expect(await insert(phrase, 2, 'Other.', 1)).toBe('23514'); // restore must copy the snapshot
  expect(await insert(phrase, 2, 'Other.', 0)).toBe('23514');
  expect(await insert('fresh storage', 1, null)).toBe('23514'); // nothing to remove
  for (const bad of ['Upper Case', ' leading', 'trailing?', 'two  spaces', '/command', 'a'.repeat(121), 'bell\u0007', '']) {
    expect(await insert(bad, 1, 'x'), bad).toBe('23514');
  }
  for (const bad of ['', ' padded', 'x'.repeat(1201), 'tab\there', 'cr\rhere', 'café']) {
    expect(await insert('fresh storage', 1, bad), JSON.stringify(bad)).toBe('23514');
  }
  expect(await insert('fresh storage', 1, 'line one\nline two')).toBe('ok');
  expect(await sql`update app.chat_workflow_revision set instructions='x' where phrase=${phrase}`.then(() => 'ok', e => e.code)).toBe('42501');
  expect(await sql`delete from app.chat_workflow_revision where phrase=${phrase}`.then(() => 'ok', e => e.code)).toBe('42501');
  expect(await sql`truncate app.chat_workflow_revision`.then(() => 'ok', e => e.code)).toBe('42501');
  const [grants] = await sql`select
    has_table_privilege('koup_agents_api','app.chat_workflow_revision','SELECT') as sel,
    has_table_privilege('koup_agents_api','app.chat_workflow_revision','INSERT') as ins,
    has_table_privilege('koup_agents_api','app.chat_workflow_revision','UPDATE') as upd,
    has_table_privilege('koup_agents_api','app.chat_workflow_revision','DELETE') as del,
    has_table_privilege('koup_agents_api','app.chat_workflow_revision','TRUNCATE') as trunc,
    has_table_privilege('koup_ai_runtime','app.chat_workflow_revision','SELECT') as mcp,
    has_schema_privilege('koup_ai_runtime','app','USAGE') as mcp_schema,
    has_table_privilege('koup_agents_api','app.preference_revision','UPDATE') as other`;
  expect(grants).toEqual({ sel: true, ins: true, upd: false, del: false, trunc: false, mcp: false, mcp_schema: false, other: true });
  // No MCP function mentions the table, and no function was added for the AI runtime.
  const [mcp] = await sql`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='app_mcp' and p.prosrc like '%chat_workflow%'`;
  expect(mcp).toEqual({ n: 0 });
  const [ai] = await sql`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where p.proname like 'chat_workflow%' and has_function_privilege('koup_ai_runtime', p.oid, 'EXECUTE')`;
  expect(ai).toEqual({ n: 0 });
});
