import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type { SessionInfo, SupportChats, SupportPreview, SupportTranscript } from '@koup-agents/contracts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';

const pg = new PGlite();
function query(conn: PGlite | Transaction) {
  return Object.assign(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = parts.reduce((text, part, i) => text + '$' + i + part);
    return (await conn.query(sql, args)).rows;
  }, { json: JSON.stringify });
}
const sql = Object.assign(query(pg), {
  begin: (fn: (q: ReturnType<typeof query>) => Promise<unknown>) => pg.transaction(tx => fn(query(tx))),
});
const origin = 'http://127.0.0.1:4400';
const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
const app = createApp(cfg, new FakeRunner());
const owner = crypto.randomUUID(), member = crypto.randomUUID(), admin = crypto.randomUUID();
const client = crypto.randomUUID(), chat = crypto.randomUUID(), other = crypto.randomUUID(), card = crypto.randomUUID();
const archived = crypto.randomUUID(), foreign = crypto.randomUUID(), mine = crypto.randomUUID();
const cookie = (id: string) => COOKIE + '=' + signSession(cfg.sessionSecret, id);
const server = { requestIP: () => null, timeout() {} };
let restore: () => void;

beforeAll(async () => {
  await pg.exec('create role koup_agents_api; create role koup_ai_runtime;');
  for (const path of ['migrations/0001_init', 'migrations/0002_personal', 'migrations/0003_studio',
    'migrations/0008_artifacts', 'migrations/0012_support_preview', 'migrations/0013_support_revocation', 'repeatable/15_permissions',
    'repeatable/20_private', 'repeatable/90_grants']) {
    await pg.exec(await Bun.file(new URL('../../../packages/db/' + path + '.sql', import.meta.url)).text());
  }
  // The message column from 0019 (the preview lists chat messages only), without 0019's other dependencies.
  await pg.exec(`alter table app.message add column visibility text not null default 'chat' check (visibility in ('chat','internal'))`);
  await pg.exec('set role koup_agents_api');
  await sql`insert into app.app_user(id,handle,display_name,role,can_kill_switch,can_admin,persona_instructions) values
    (${owner},'owner','Owner','owner',true,true,''), (${admin},'admin','Admin','ops_manager',false,true,''),
    (${member},'member','Member','account_manager',false,false,'PRIVATE preferences')`;
  await sql`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Assigned'),(2,gen_random_uuid(),'PRIVATE client')`;
  await sql`insert into app.user_client_access values (${member},${client})`;
  await sql`insert into app.agent(id,name,kind,access_group,description,sort) values ('account_analyst','Analyst','ai','analyst','',1), ('mother','Mother','ai','front','',2)`;
  await sql`insert into app.user_agent_access values (${member},'analyst',1)`;
  await sql`insert into app.agent_tool values ('account_analyst','report'), ('account_analyst','query_data'), ('mother','booking_counts')`;
  await sql`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${member},'account_analyst','{query_data}')`;
  await sql`insert into app.conversation(id,user_id,title,archived_at) values
    (${chat},${member},'PRIVATE title',null), (${other},${member},'PRIVATE second',null),
    (${archived},${member},'PRIVATE archived',now()), (${foreign},${admin},'PRIVATE foreign',null),
    (${mine},${owner},'Owner chat',null)`;
  await sql`insert into app.message(conversation_id,role,content,created_at) values
    (${chat},'user','PRIVATE question',now()-interval '1 minute'), (${chat},'assistant','PRIVATE answer',now()),
    (${chat},'system','PRIVATE system',now()), (${other},'user','PRIVATE other',now()), (${mine},'user','Owner question',now())`;
  await sql`insert into app.card(id,kind,agent_id,title,progress,origin,acting_user_id,client_scope,conversation_id,input)
    values (${card},'question','account_analyst','PRIVATE title','PRIVATE progress','user',${member},
      array[${client}::uuid],${chat},'{"text":"PRIVATE body"}')`;
  const mock = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  restore = () => mock.mockRestore();
}, 20000);

afterAll(async () => { restore?.(); await pg.close(); });

async function call<T = unknown>(as: string, path: string, method = 'GET', body?: object, status = 200) {
  const res = await app.handle(new Request(origin + '/api' + path, {
    method, headers: { cookie: as, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
  }), server);
  expect(res.status, method + ' ' + path).toBe(status);
  const text = await res.text();
  if (status !== 200) expect(text).not.toContain('PRIVATE');
  return { data: JSON.parse(text) as T, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', headers: res.headers };
}

async function start(userId = member) {
  const { cookie: as } = await call(cookie(owner), '/view-as', 'POST', { userId });
  const { data, headers } = await call<SessionInfo>(as, '/session');
  expect(headers.get('cache-control')).toContain('no-store');
  expect(data.user.id).toBe(userId);
  expect(data.persona).toBeUndefined();
  expect(data.livePort).toBeUndefined();
  const previewId = data.viewingAs!.previewId;
  return { as, previewId, read: (conversationId: string = chat, status = 200) =>
    call<SupportTranscript>(as, '/view-as/chat', 'POST', { previewId, conversationId }, status) };
}

async function deniedRoutes(as: string) {
  const conversation = '/conversations/' + chat;
  for (const path of ['/artifacts/pinned', '/conversations?limit=100', conversation, conversation + '/tasks', conversation + '/artifacts?messageId=board',
    conversation + '/reports/1', conversation + '/creatives/1', '/cards?live=1&mine=1', '/cards/' + card, '/client-groups',
    '/client-groups/' + client + '/messages', '/approvals', '/change-requests', '/daily-runs', '/briefs', '/dashboards',
    '/studio/work', '/studio/directory', '/agent-capabilities', '/access', '/audit', '/users/sign-in',
    '/persona/history', '/agent-suggestions', '/access/effective/' + member, conversation + '/coaching/' + card]) {
    await call(as, path, 'GET', undefined, 403);
  }
  for (const path of [conversation + '/stream', '/board/stream', '/client-groups/' + client + '/stream']) {
    await call(as, path, 'GET', undefined, 403);
    const res = await app.handle(new Request(origin + '/api' + path, { headers: { origin, cookie: as, upgrade: 'websocket' } }),
      { ...server, upgrade() { throw Error('Unexpected upgrade'); } });
    expect(res?.status).toBe(403);
  }
  for (const [method, path] of [['POST', '/session'], ['POST', '/view-as'], ['PATCH', '/persona'], ['POST', conversation + '/messages'],
    ['POST', '/agent-suggestions'], ['POST', conversation + '/retry'], ['PATCH', conversation + '/artifacts'], ['POST', '/approvals/' + card + '/approve']] as const) {
    await call(as, path, method, { userId: member }, 403);
  }
}

test('default preview limits even an Admin to permissions, counts and a masked chooser', async () => {
  for (const id of [admin, member]) await call(cookie(id), '/view-as', 'POST', { userId: member }, 403);
  for (const id of [owner, crypto.randomUUID()]) await call(cookie(owner), '/view-as', 'POST', { userId: id }, 404);
  for (const id of [owner, admin, member]) {
    await call(cookie(id), '/view-as/chat', 'POST', { conversationId: chat, previewId: crypto.randomUUID() }, 403);
    await call(cookie(id), '/view-as/chats', 'GET', undefined, 403);
  }
  const { as, previewId } = await start();
  expect((await call<SupportPreview>(as, '/view-as')).data).toEqual({
    previewId, user: expect.objectContaining({ id: member, approvalPower: 'none' }), canReadGroups: false,
    clients: ['Assigned'], activity: { running: 0, waiting: 1 }, read: null,
    specialists: [{ name: 'Analyst', level: 1, enabled: true, reports: true, bookings: false, queries: false },
      { name: 'Mira', level: 1, enabled: true, reports: false, bookings: true, queries: false }],
  });
  await sql`update app.specialist_access set disabled_tools='{query_data,report}' where user_id=${member}`;
  try {
    const current = (await call<SupportPreview>(as, '/view-as')).data;
    expect(current.specialists.find(s=>s.name==='Mira')?.bookings).toBe(false);
  } finally {
    await sql`update app.specialist_access set disabled_tools='{query_data}' where user_id=${member}`;
  }
  const list = (await call<SupportChats>(as, '/view-as/chats')).data;
  expect(list.previewId).toBe(previewId);
  expect(list.chats.map(c => c.id).sort()).toEqual([chat, other].sort());
  for (const row of list.chats) expect(Object.keys(row).sort()).toEqual(['id', 'updatedAt']);
  await deniedRoutes(as);
  const manager = await start(admin);
  await deniedRoutes(manager.as);
  expect((await call<SupportPreview>(manager.as, '/view-as')).data.clients).toEqual([]);
  await manager.read(chat, 404);
});

test('one immutable snapshot, content-free audit, explicit close and expiry without ordinary route access', async () => {
  const { as, read, previewId } = await start();
  for (const id of [foreign, archived, mine, crypto.randomUUID()]) await read(id, 404);
  await read('bad-id', 400);
  await call(as, '/view-as/chat', 'POST', { previewId, conversationId: chat, userId: admin }, 400);
  const { data, headers } = await read();
  expect(headers.get('cache-control')).toContain('no-store');
  expect(data.messages).toEqual([
    { role: 'user', content: 'PRIVATE question', createdAt: expect.any(String) },
    { role: 'assistant', content: 'PRIVATE answer', createdAt: expect.any(String) },
  ]);
  const ttl = Date.parse(data.expiresAt) - Date.now();
  expect(ttl).toBeGreaterThan(290000);
  expect(ttl).toBeLessThanOrEqual(300000);
  await read(chat, 409);
  await read(other, 409);
  await call(as, '/view-as/chat', 'GET', undefined, 400);
  await deniedRoutes(as);
  const status = async () => (await call<SupportPreview>(as, '/view-as')).data.read;
  expect(await status()).toEqual({ id: data.id, expiresAt: data.expiresAt });
  await call(as, '/view-as/chat/' + crypto.randomUUID(), 'DELETE', undefined, 409);
  await call(as, '/view-as/chat/' + data.id, 'DELETE');
  expect(await status()).toBeNull();
  const next = await read(other);
  expect(next.data.messages.map(m => m.content)).toEqual(['PRIVATE other']);
  await call(as, '/view-as/chat/' + data.id, 'DELETE', undefined, 409);
  await sql`update app.support_preview set expires_at=clock_timestamp()-interval '1 second' where id=${previewId}`;
  expect(await status()).toBeNull();
  const audit = await sql`select actor_user_id, action, target_id, outcome, details from app.audit_log
    where action like 'support_chat_%' order by id`;
  expect(JSON.stringify(audit)).not.toContain('PRIVATE');
  expect(audit).toContainEqual({ actor_user_id: owner, action: 'support_chat_read', target_id: chat, outcome: 'allowed', details: { userId: member } });
  expect(audit).toContainEqual({ actor_user_id: owner, action: 'support_chat_read', target_id: foreign, outcome: 'denied', details: { userId: member } });
  expect(audit).toContainEqual({ actor_user_id: owner, action: 'support_chat_end', target_id: other, outcome: 'allowed', details: { userId: member, reason: 'expired' } });
});

test('client scope, specialist, archived chat and both principals are rechecked after selection and open', async () => {
  const { as, read } = await start();
  const status = async () => (await call<SupportPreview>(as, '/view-as')).data.read;
  await read();
  await sql`delete from app.user_client_access where user_id=${member}`;
  expect(await status()).toBeNull();
  expect((await call<SupportChats>(as, '/view-as/chats')).data.chats.map(c => c.id)).toEqual([other]);
  await read(chat, 404);
  await sql`insert into app.user_client_access values (${member},${client})`;
  expect(await status()).toBeNull();
  await read();
  await sql`update app.specialist_access set level=0 where user_id=${member}`;
  expect(await status()).toBeNull();
  await read(chat, 404);
  await sql`update app.specialist_access set level=null where user_id=${member}`;
  await read();
  await sql`update app.conversation set archived_at=now() where id=${chat}`;
  expect(await status()).toBeNull();
  await read(chat, 404);
  await sql`update app.conversation set archived_at=null where id=${chat}`;
  await read();
  await sql`update app.app_user set active=false where id=${member}`;
  await read(chat, 401);
  await sql`update app.app_user set active=true where id=${member}`;
  await read(chat, 401);
  const promoted = await start();
  await sql`update app.app_user set can_kill_switch=true where id=${member}`;
  await sql`update app.app_user set can_kill_switch=false where id=${member}`;
  await promoted.read(chat, 401);
  const revoked = await start();
  await revoked.read();
  await sql`update app.app_user set can_kill_switch=false where id=${owner}`;
  await revoked.read(chat, 401);
  await sql`update app.app_user set can_kill_switch=true where id=${owner}`;
  await revoked.read(chat, 401);
  expect(await sql`select id from app.support_preview where owner_id=${owner}`).toHaveLength(0);
});

test('replacement, exit and sign-out invalidate old previews without changing normal workspace access', async () => {
  const first = await start();
  await first.read();
  const next = await start();
  await first.read(chat, 401);
  await call(next.as, '/view-as/chat', 'POST', { previewId: first.previewId, conversationId: chat }, 403);
  await call(next.as, '/view-as', 'DELETE', { previewId: first.previewId }, 403);
  await next.read();
  const exit = await call(next.as, '/view-as', 'DELETE', { previewId: next.previewId });
  await next.read(chat, 401);
  await call(next.as, '/session', 'POST', { userId: member }, 401);
  expect((await call(next.as, '/session', 'GET', undefined, 401)).cookie).toBe(COOKIE + '=');
  expect((await call<SessionInfo>(exit.cookie, '/session')).data.user.id).toBe(owner);
  const final = await start();
  await final.read();
  expect((await call(final.as, '/session', 'DELETE')).cookie).toBe(COOKIE + '=');
  await final.read(chat, 401);
  await call(exit.cookie, '/conversations/' + chat, 'GET', undefined, 404);
  expect(JSON.stringify((await call(exit.cookie, '/conversations/' + mine)).data)).toContain('Owner question');
  expect(JSON.stringify((await call(cookie(member), '/conversations/' + chat)).data)).toContain('PRIVATE answer');
});
