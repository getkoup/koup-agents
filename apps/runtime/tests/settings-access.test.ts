import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import type { AccessMatrixRow, EffectiveAccess } from '@koup-agents/contracts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';

// Real permissions, scoped views and API role. Replace only the foreign transport
// and the postgres.js connection, with no listener, worker or persistent database.
const pg = new PGlite();
function query(conn: PGlite | Transaction) {
  return Object.assign(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const sql = parts.reduce((text, part, i) => text + '$' + i + part);
    return (await conn.query(sql, args)).rows;
  }, { json: JSON.stringify });
}
const sql = Object.assign(query(pg), {
  begin: <T>(fn: (tx: database.Tx) => Promise<T>) => pg.transaction(async conn => {
    const tx = Object.assign(query(conn), {
      async savepoint(read: (q: database.Tx) => Promise<unknown>) {
        await conn.exec('savepoint source');
        try { return await read(tx); }
        catch (error) { await conn.exec('rollback to source'); throw error; }
      },
    }) as unknown as database.Tx;
    return fn(tx);
  }),
});
const origin = 'http://127.0.0.1:4400';
const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
const app = createApp(cfg, new FakeRunner());
const owner = crypto.randomUUID(), admin = crypto.randomUUID(), user = crypto.randomUUID();
const system = crypto.randomUUID(), legacyOwner = crypto.randomUUID(), client = crypto.randomUUID();
const location = crypto.randomUUID(), second = crypto.randomUUID();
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
  await sql`insert into src.client(id,status) values (${client},'active'), (${second},'active')`;
  await sql`insert into src.agency_integration_mapping(id,client_id,provider,external_location_id) values
    (${location},${client},'ghl','PRIVATE location'), (gen_random_uuid(),${client},'ghl','another')`;
  await sql`insert into src.agency_ghl_appointment(id,integration_mapping_id)
    select gen_random_uuid(),id from src.agency_integration_mapping where provider='ghl'`;
  await sql`insert into src.agency_source_account(id,client_id,platform,status,data_provider,connector,external_account_name,last_synced_at)
    values (gen_random_uuid(),${client},'facebook','active','windsor','facebook_leads','PRIVATE forms','2025-03-12'),
           (gen_random_uuid(),${second},'meta','active','windsor','facebook','PRIVATE spend','2025-03-11')`;
  await pg.exec('reset role; set session authorization koup_agents_api');
  await sql`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Assigned'),(2,${second},'PRIVATE client')`;
  await sql`insert into app.app_user(id,handle,display_name,role,can_kill_switch,can_admin) values
    (${owner},'owner','Owner','owner',true,true), (${admin},'ops','Admin','ops_manager',false,true),
    (${user},'member','Member','account_manager',false,false), (${system},'system','System','system',false,false),
    (${legacyOwner},'legacy','Legacy','owner',false,false)`;
  await sql`insert into app.user_client_access values (${user},${client}),(${owner},${second})`;
  await sql`insert into app.user_agent_access values (${user},'analyst',1)`;
  await sql`insert into app.agent(id,name,kind,access_group,description,sort,instructions) values
    ('mother','Mother','ai','front','',1,''), ('account_analyst','Analyst','ai','analyst','',2,'PRIVATE instructions'),
    ('sales_manager','PRIVATE sales','ai','sales','',3,''), ('safety_reviewer','PRIVATE safety','ai',null,'',4,'')`;
  await sql`insert into app.agent_tool values ('mother','report'),('mother','query_data'),('account_analyst','report'),
    ('account_analyst','query_data'),('account_analyst','retired_tool'),('account_analyst','handoff'),('sales_manager','report'),('safety_reviewer','report')`;
  await sql`insert into app.handoff_rule values ('account_analyst','sales_manager')`;
  await sql`insert into app.specialist_access(user_id,agent_id,disabled_tools)
    values (${user},'account_analyst','{query_data,legacy_tool}')`;
  const pool = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
  const scoped = spyOn(database, 'withActingUser').mockImplementation((id, scope, fn) => sql.begin(async tx => {
    await tx`select set_config('app.acting_user',${id},true), set_config('app.client_scope',${scope ? '{'+scope.join(',')+'}' : ''},true)`;
    return fn(tx);
  }));
  restore = () => { scoped.mockRestore(); pool.mockRestore(); };
}, 20000);
afterAll(async () => { restore?.(); await pg.close(); });

async function call<T = unknown>(actor: string, path: string, status = 200, method = 'GET', body?: object) {
  const res = await app.handle(new Request(origin + '/api' + path, {
    method, headers: { cookie: COOKIE + '=' + signSession(cfg.sessionSecret, actor), 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  expect(res.status, method + ' ' + path).toBe(status);
  if (status === 200 && path.startsWith('/access/effective/')) expect(res.headers.get('cache-control')).toContain('no-store');
  const text = await res.text();
  if (status !== 200) expect(text).not.toContain('PRIVATE');
  return JSON.parse(text) as T;
}
const access = (actor: string, target = actor, status = 200) => call<EffectiveAccess>(actor, '/access/effective/' + target, status);

test('only self and authorized managers see effective grants, with no setup, foreign inventory or blocked skills', async () => {
  for (const target of [admin, owner, crypto.randomUUID(), 'invalid']) await access(user, target, 404);
  for (const target of [owner, legacyOwner, system]) await access(admin, target, 404);
  await access(owner, system, 404);
  await call(user, '/user-agents/' + user, 403);
  const self = await access(user);
  expect(self.clients).toEqual([{ ordinal: 1, name: 'Assigned', coverage: { ghl: 'complete', meta: 'complete', attribution: true, metaSpend: false } }]);
  expect(self.specialists).toEqual([{ id: 'account_analyst', name: 'Analyst', kind: 'ai', level: 1,
    skills: [{ tool: 'report', label: 'Run standard reports' }] }]);
  expect(JSON.stringify(self)).not.toMatch(/PRIVATE|legacy_tool|retired_tool|query_data|handoff/);
  expect(await access(admin, user)).toEqual(self);
  expect(await access(owner, user)).toEqual(self);
  expect(await access(admin)).toMatchObject({ clients: [], manageClients: true, assignGroups: false });
  expect((await access(owner)).clients[0]?.coverage).toMatchObject({ metaSpend: true, ghl: 'incomplete' });
});

test('legacy coordinator grants do not imply booking counts, and current overrides and sources take effect', async () => {
  expect((await access(user)).directBookingSkill).toBe(false);
  await sql`insert into app.agent_tool values ('mother','booking_counts')`;
  try {
    expect((await access(user)).directBookingSkill).toBe(true);
    await sql`insert into app.source_account_access(account_id,enabled,updated_by) values (${location},false,${owner})`;
    expect((await access(user)).clients[0]?.coverage?.ghl).toBe('incomplete');
    await sql`update app.source_connection set enabled=false where platform='ghl'`;
    expect((await access(user)).clients[0]?.coverage?.ghl).toBe('disabled');
    await sql`update app.specialist_access set disabled_tools='{report}' where user_id=${user}`;
    const blocked = await access(user);
    expect(blocked.directBookingSkill).toBe(false);
    expect(blocked.specialists[0]?.skills.map(s => s.tool)).toEqual(['query_data']);
    await sql`update app.specialist_access set level=0,disabled_tools='{}' where user_id=${user}`;
    expect(await access(user)).toMatchObject({ directBookingSkill: false, specialists: [], clients: [{ coverage: null }] });
    await sql`update app.app_user set active=false where id=${user}`;
    expect(await access(admin, user)).toMatchObject({ active: false, clients: [], specialists: [] });
  } finally {
    await sql`update app.app_user set active=true where id=${user}`;
    await sql`update app.specialist_access set level=null,disabled_tools='{query_data,legacy_tool}' where user_id=${user}`;
    await sql`update app.source_connection set enabled=true where platform='ghl'`;
    await sql`delete from app.source_account_access where account_id=${location}`;
    await sql`delete from app.agent_tool where agent_id='mother' and tool='booking_counts'`;
  }
});

test('Admin client management is independent of delegation, individual limits and data access', async () => {
  const path = '/access/users/' + user;
  const levels = { front: 1, analyst: 2, meta: 0, creative: 0, sales: 0, liaison: 0, success: 0 };
  const change = { clientOrdinals: [1], agentLevels: levels };
  expect(await call(admin, '/access')).toMatchObject({ adminCanAssign: false });
  expect(await call(admin, '/user-agents/' + user)).toMatchObject({ agents: [
    { id: 'account_analyst', enabled: true, defaultLevel: 1, level: 1 }, { id: 'sales_manager', defaultLevel: 0 },
  ] });
  await call(admin, path, 403, 'PUT', change);
  await call(admin, path, 403, 'PUT', { clientOrdinals: [1], canAdmin: true });
  await call(admin, path, 200, 'PUT', { clientOrdinals: [] });
  expect((await access(user)).clients).toEqual([]);
  await call(owner, '/admin-assign', 200, 'PUT', { enabled: true });
  try {
    expect((await access(admin)).assignGroups).toBe(true);
    expect(await call(admin, '/access')).toMatchObject({ adminCanAssign: true });
    for (const id of [owner, legacyOwner, admin]) await call(admin, '/access/users/' + id, 403, 'PUT', change);
    await call(admin, '/user-agents/' + user, 403, 'PUT', { agentId: 'account_analyst', level: 2, disabledTools: [] });
    await call(admin, path, 200, 'PUT', change);
    expect((await access(user)).specialists[0]?.level).toBe(2);
    expect((await access(admin)).clients).toEqual([]);
  } finally {
    await call(owner, '/admin-assign', 200, 'PUT', { enabled: false });
    await sql`update app.user_agent_access set level=1 where user_id=${user} and access_group='analyst'`;
  }
  await call(admin, path, 403, 'PUT', change);
});

test('an unreadable source preserves local grants without reporting a usable mapping', async () => {
  await pg.exec('set session authorization postgres; revoke select on koup_data.clients from koup_agents_api; set session authorization koup_agents_api');
  try {
    const result = await access(user);
    expect(result.clients).toEqual([{ ordinal: 1, name: 'Assigned', coverage: null }]);
    expect(result.specialists[0]?.skills.map(s => s.tool)).toEqual(['report']);
  } finally {
    await pg.exec('set session authorization postgres; grant select on koup_data.clients to koup_agents_api; set session authorization koup_agents_api');
  }
});

test('client removal hides the whole chat, cancels invalid work and leaves briefs paused after restoration', async () => {
  const chat = crypto.randomUUID(), card = crypto.randomUUID(), brief = crypto.randomUUID();
  await sql`insert into app.conversation(id,user_id,title) values (${chat},${user},'PRIVATE title')`;
  await sql`insert into app.card(id,kind,agent_id,title,origin,acting_user_id,client_scope,conversation_id)
    values (${card},'question','account_analyst','PRIVATE title','user',${user},array[${client}::uuid],${chat})`;
  await sql`insert into app.brief(id,user_id,client_id,days,local_time,timezone,next_run_at)
    values (${brief},${user},${client},'daily','09:00','UTC',now() + interval '1 day')`;
  const state = () => sql`select app_private.conversation_visible(${user},${chat}) as visible,
    c.status as job, b.status as schedule from app.card c cross join app.brief b where c.id=${card} and b.id=${brief}`;
  expect(await state()).toEqual([{ visible: true, job: 'queued', schedule: 'active' }]);
  const path = '/access/users/' + user;
  await call(admin, path, 200, 'PUT', { clientOrdinals: [] });
  expect(await state()).toEqual([{ visible: false, job: 'cancelled', schedule: 'paused' }]);
  await call(admin, path, 200, 'PUT', { clientOrdinals: [1] });
  expect(await state()).toEqual([{ visible: true, job: 'cancelled', schedule: 'paused' }]);
});

type Inventory = {
  connections: { id: string; enabled: boolean; accountCount: number | null; accessible?: boolean }[];
  accounts: { clientId: string; id: string; platform: string; enabled: boolean; lastSyncedAt?: string; metaSpend?: boolean }[];
};
const inventory = (actor: string) => call<Inventory>(actor, '/connections');

test('management inventory reveals sync evidence only with current client and query access', async () => {
  await call(user, '/connections', 403);
  const adminRows = await inventory(admin);
  expect(adminRows.accounts).toHaveLength(4);
  expect(JSON.stringify(adminRows)).not.toMatch(/lastSyncedAt|metaSpend|PRIVATE location/);
  const owned = await inventory(owner);
  expect(owned.accounts.filter(a => a.lastSyncedAt)).toEqual([
    expect.objectContaining({ clientId: second, metaSpend: true, lastSyncedAt: expect.stringContaining('2025-03-11') }),
  ]);
  expect(owned.connections.find(c => c.id === 'ghl')).toMatchObject({ enabled: true, accountCount: 2 });
  expect(owned.connections.find(c => c.id === 'square')).toMatchObject({ accountCount: null, accessible: true });
  await sql`insert into app.user_client_access values (${admin},${client})`;
  await sql`insert into app.user_agent_access values (${admin},'analyst',1)`;
  await sql`insert into app.specialist_access(user_id,agent_id,disabled_tools) values (${admin},'account_analyst','{query_data}')`;
  try {
    expect(JSON.stringify(await inventory(admin))).not.toContain('lastSyncedAt');
    await sql`update app.specialist_access set disabled_tools='{report}' where user_id=${admin}`;
    expect((await inventory(admin)).accounts.filter(a => a.lastSyncedAt)).toEqual([
      expect.objectContaining({ clientId: client, metaSpend: false, lastSyncedAt: expect.stringContaining('2025-03-12') }),
    ]);
    await sql`update app.source_connection set enabled=false where platform='meta'`;
    const disabled = await inventory(admin);
    expect(disabled.connections.find(c => c.id === 'meta')).toMatchObject({ enabled: false, accountCount: 2 });
    expect(JSON.stringify(disabled)).not.toContain('lastSyncedAt');
  } finally {
    await sql`update app.source_connection set enabled=true where platform='meta'`;
    await sql`delete from app.specialist_access where user_id=${admin}`;
    await sql`delete from app.user_agent_access where user_id=${admin}`;
    await sql`delete from app.user_client_access where user_id=${admin}`;
  }
});

test('only the Owner can disable an individual mapping and it changes current coverage', async () => {
  const path = '/connected-accounts/' + location;
  await call(admin, path, 403, 'PATCH', { enabled: false });
  await call(admin, '/connections/ghl', 403, 'PATCH', { enabled: false });
  await call(owner, path, 200, 'PATCH', { enabled: false });
  try {
    const data = await inventory(owner);
    expect(data.accounts.find(a => a.id === location)?.enabled).toBe(false);
    expect(data.connections.find(c => c.id === 'ghl')).toMatchObject({ enabled: true, accountCount: 2 });
    expect((await access(user)).clients[0]?.coverage?.ghl).toBe('incomplete');
    await sql`update app.specialist_access set disabled_tools='{legacy_tool}' where user_id=${user}`;
    expect((await access(user)).specialists[0]?.skills.map(s => s.tool)).toEqual(['query_data', 'report']);
    const rows = await database.withActingUser(user, null, async tx =>
      tx<{ remaining: number }[]>`select count(*)::integer as remaining from koup_data.appointments where client_id=${client}`);
    expect(rows[0]?.remaining).toBe(1);
  } finally {
    await sql`update app.specialist_access set disabled_tools='{query_data,legacy_tool}' where user_id=${user}`;
    await call(owner, path, 200, 'PATCH', { enabled: true });
  }
  expect((await access(user)).clients[0]?.coverage?.ghl).toBe('complete');
});

test('unreadable mappings do not appear empty or erase switch state', async () => {
  await pg.exec('set session authorization postgres; revoke select on app_private.connection_inventory from koup_agents_api; set session authorization koup_agents_api');
  try {
    const data = await inventory(owner);
    expect(data.accounts).toEqual([]);
    expect(data.connections.find(c => c.id === 'ghl')).toMatchObject({ enabled: true, accountCount: null });
    expect(data.connections.find(c => c.id === 'square')?.accessible).toBe(true);
  } finally {
    await pg.exec('set session authorization postgres; grant select on app_private.connection_inventory to koup_agents_api; set session authorization koup_agents_api');
  }
});

test('optional read failures leave other source mappings and current grants intact', async () => {
  await pg.exec(`set session authorization postgres;
    revoke select on koup_data.source_accounts from koup_agents_api;
    revoke execute on function app_private.square_accessible() from koup_agents_api;
    set session authorization koup_agents_api`);
  try {
    const data = await inventory(owner);
    expect(data.accounts).toHaveLength(4);
    expect(JSON.stringify(data.accounts)).not.toContain('lastSyncedAt');
    expect(data.connections.find(c => c.id === 'square')).toMatchObject({ accessible: false, enabled: true });
    expect((await access(user)).clients[0]?.coverage?.ghl).toBe('complete');
  } finally {
    await pg.exec(`set session authorization postgres;
      grant select on koup_data.source_accounts to koup_agents_api;
      grant execute on function app_private.square_accessible() to koup_agents_api;
      set session authorization koup_agents_api`);
  }
});

test('a missing spend view leaves direct bookings eligible and managers do not inherit others’ sync clocks', async () => {
  const self = (await access(owner)).clients[0]?.coverage;
  expect(self?.oldestSpendSync).toContain('2025-03-11');
  await sql`insert into app.user_client_access values (${user},${second})`;
  await sql`insert into app.agent_tool values ('mother','booking_counts')`;
  try {
    expect((await access(user)).clients[1]?.coverage?.oldestSpendSync).toEqual(self?.oldestSpendSync);
    for (const manager of [admin, owner]) {
      const coverage = (await access(manager, user)).clients[1]?.coverage;
      expect(coverage?.metaSpend).toBe(true);
      expect(coverage).not.toHaveProperty('oldestSpendSync');
    }
    await pg.exec('set session authorization postgres; revoke select on koup_data.meta_spend_accounts from koup_agents_api; set session authorization koup_agents_api');
    const result = await access(user);
    expect(result.directBookingSkill).toBe(true);
    expect(result.clients[0]?.coverage).toMatchObject({ ghl: 'complete', metaSpend: null });
  } finally {
    await pg.exec('set session authorization postgres; grant select on koup_data.meta_spend_accounts to koup_agents_api; set session authorization koup_agents_api');
    await sql`delete from app.user_client_access where user_id=${user} and client_id=${second}`;
    await sql`delete from app.agent_tool where agent_id='mother' and tool='booking_counts'`;
  }
});

test('custom agents need explicit grants and disabling the specialist removes it without changing client access', async () => {
  const path = '/user-agents/' + user;
  const override = { agentId: 'custom_test', level: 1, disabledTools: ['query_data'] };
  await sql`insert into app.agent(id,name,kind,access_group,description,sort,template_agent_id,hermes_profile)
    values ('custom_test','Custom','ai','analyst','PRIVATE',10,'account_analyst','custom_test')`;
  await sql`insert into app.agent_tool values ('custom_test','report'), ('custom_test','query_data')`;
  try {
    expect((await access(user)).specialists.map(s => s.id)).not.toContain('custom_test');
    await call(admin, path, 403, 'PUT', override);
    await call(owner, path, 200, 'PUT', override);
    const allowed = (await access(user)).specialists.find(s => s.id === 'custom_test');
    expect(allowed?.skills.map(s => s.tool)).toEqual(['report']);
    await sql`update app.agent set enabled=false where id='custom_test'`;
    const restricted = await access(user);
    expect(restricted.specialists.map(s => s.id)).not.toContain('custom_test');
    expect(restricted.clients.map(c => c.ordinal)).toEqual([1]);
  } finally {
    await sql`delete from app.specialist_access where agent_id='custom_test'`;
    await sql`delete from app.agent_tool where agent_id='custom_test'`;
    await sql`delete from app.agent where id='custom_test'`;
  }
});

test('removing administration and approval authority preserves the job title and personal client grants', async () => {
  const path = '/access/users/' + user;
  const grants = { clientOrdinals: [1], canAdmin: true, approvalPower: 'all' };
  await call(admin, path, 403, 'PUT', grants);
  try {
    await call(owner, path, 200, 'PUT', grants);
    expect(await access(user)).toMatchObject({ manageClients: true, assignGroups: false, approvalPower: 'all' });
    await call(user, '/connections');
  } finally {
    await call(owner, path, 200, 'PUT', { clientOrdinals: [1], canAdmin: false, approvalPower: 'none' });
  }
  await call(user, '/connections', 403);
  await access(user, admin, 404);
  expect(await access(user)).toMatchObject({ manageClients: false, approvalPower: 'none', clients: [{ ordinal: 1 }] });
  expect(await sql`select role from app.app_user where id=${user}`).toEqual([{ role: 'account_manager' }]);
});

test('a stale directory edit cannot silently undo a newer grant or revocation', async () => {
  const path = '/access/users/' + user;
  const directory = await call<{ rows: AccessMatrixRow[] }>(owner, '/access');
  const original = directory.rows.find(r => r.user.id === user)!;
  expect(original.version).toMatch(/^[a-f0-9]{64}$/);
  const remove = await call<AccessMatrixRow>(admin, path, 200, 'PUT', { expectedVersion: original.version, clientOrdinals: [] });
  try {
    expect(remove.version).not.toEqual(original.version);
    const stale = { expectedVersion: original.version, clientOrdinals: original.clientOrdinals, role: 'media_buyer' };
    await call(owner, path, 409, 'PUT', stale);
    await call(admin, path, 403, 'PUT', stale);
    expect((await access(user)).clients).toEqual([]);
    expect(await sql`select role from app.app_user where id=${user}`).toEqual([{ role: 'account_manager' }]);
  } finally {
    await call(owner, path, 200, 'PUT', { expectedVersion: remove.version, clientOrdinals: [1] });
  }
  await call(admin, path, 409, 'PUT', { expectedVersion: remove.version, clientOrdinals: [] });
  expect((await access(user)).clients.map(c => c.ordinal)).toEqual([1]);
});
