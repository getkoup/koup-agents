// Integration tests against the live app database (bun run db:up, db:migrate and db:seed first).
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import postgres from 'postgres';
import { env, loadEnv } from '../src/env';
import { hashRunToken, issueRunToken, revokeRunToken } from '../src/index';
import { userId } from '../src/seed-data';

loadEnv();
const base = { host: '127.0.0.1', port: Number(env('KOUP_DB_PORT', '55450')), database: 'koup_agents', max: 1, onnotice: () => {} };
const admin = postgres({ ...base, username: 'postgres', password: env('KOUP_DB_SUPERUSER_PASSWORD') });
const runtime = postgres({ ...base, username: 'koup_ai_runtime', password: env('KOUP_MCP_DB_PASSWORD') });
const api = postgres({ ...base, username: 'koup_agents_api', password: env('KOUP_API_DB_PASSWORD') });

const OWNER = userId(1);
async function fails(p: Promise<unknown>, re?: RegExp): Promise<void> {
  let err: unknown = null;
  try { await p; } catch (e) { err = e; }
  expect(err).not.toBeNull();
  if (re) expect(String((err as Error).message)).toMatch(re);
}
let roster: { client_id: string; name: string }[] = [];
let runId = '';
let token = '';

async function counts(tok: string | null): Promise<{ clients: number; leads: number }> {
  return runtime.begin(async (tx) => {
    if (tok !== null) await tx`select set_config('app.run_token', ${tok}, true)`;
    const [c] = await tx`select count(*)::int as n from koup_data.clients`;
    const [l] = await tx`select count(*)::int as n from koup_data.ad_daily where client_id = ${roster[0]!.client_id}`;
    return { clients: c!.n, leads: l!.n };
  });
}

async function newToken(o: { scope?: string[] | null; ttl?: number; user?: string } = {}) {
  const user = o.user ?? OWNER;
  const [card] = await admin`insert into app.card (kind, status, agent_id, title, origin, acting_user_id) values ('ticket', 'running', 'account_analyst', 'perm test', 'user', ${user}) returning id`;
  const [run] = await admin`insert into app.run (card_id, agent_id, hermes_profile, model, status) values (${card!.id}, 'account_analyst', 'koup-test', 'test', 'running') returning id`;
  runId = run!.id;
  token = await issueRunToken(admin as never, { runId, cardId: card!.id, agentId: 'account_analyst', userId: user, clientScope: o.scope ?? null, conversationId: null, ttlSeconds: o.ttl ?? 300 });
  return token;
}

beforeAll(async () => {
  roster = await admin`select client_id, name from app.client_roster order by ordinal`;
  expect(roster.length).toBe(50);
});
afterAll(async () => { await Promise.all([admin.end(), runtime.end(), api.end()]); });

describe('run token scope (koup_ai_runtime)', () => {
  test('no token, forged token: 0 rows', async () => {
    expect(await counts(null)).toEqual({ clients: 0, leads: 0 });
    expect(await counts('')).toEqual({ clients: 0, leads: 0 });
    expect(await counts('kat_' + 'A'.repeat(43))).toEqual({ clients: 0, leads: 0 });
  });
  test('valid token sees the user clients', async () => {
    const t = await newToken();
    const r = await counts(t);
    expect(r.clients).toBe(50);
    expect(r.leads).toBeGreaterThan(0);
  });
  test('token narrowed to one client sees one client', async () => {
    const t = await newToken({ scope: [roster[2]!.client_id] });
    expect((await counts(t)).clients).toBe(1);
  });
  test('a person sees only their clients', async () => {
    const t = await newToken({ user: userId(3) });
    const mine = await admin`select count(*)::int as n from app.user_client_access where user_id = ${userId(3)}`;
    expect((await counts(t)).clients).toBe(mine[0]!.n);
    expect(mine[0]!.n).toBeLessThan(50);
  });
  test('expired token: 0 rows', async () => {
    const t = await newToken({ ttl: 1 });
    await Bun.sleep(1500);
    expect(await counts(t)).toEqual({ clients: 0, leads: 0 });
  });
  test('revoked token: 0 rows', async () => {
    const t = await newToken();
    expect((await counts(t)).clients).toBe(50);
    await revokeRunToken(admin as never, runId);
    expect(await counts(t)).toEqual({ clients: 0, leads: 0 });
  });
  test('only the hash is stored', async () => {
    const t = await newToken();
    expect(t).toMatch(/^kat_[A-Za-z0-9_-]{43}$/);
    const rows = await admin`select count(*)::int as n from app.run_token where token_hash = ${hashRunToken(t)}`;
    expect(rows[0]!.n).toBe(1);
    const len = await admin`select octet_length(token_hash)::int as n from app.run_token where token_hash = ${hashRunToken(t)}`;
    expect(len[0]!.n).toBe(32);
  });
});

describe('koup_ai_runtime privileges', () => {
  test('writes are refused', async () => {
    await fails(Promise.resolve(runtime`insert into koup_data.clients (client_id) values (gen_random_uuid())`));
    await fails(Promise.resolve(runtime`update koup_data.ad_daily set spend = 0`));
    await fails(Promise.resolve(runtime`delete from koup_data.leads`));
    await fails(Promise.resolve(runtime`create table public.x (a int)`));
  });
  test('no access to app, src, src_pii', async () => {
    await fails(Promise.resolve(runtime`select * from app.card limit 1`), /permission denied/);
    await fails(Promise.resolve(runtime`select * from app.run_token limit 1`), /permission denied/);
    await fails(Promise.resolve(runtime`select * from src.agency_ghl_analytics_message limit 1`), /permission denied/);
    await fails(Promise.resolve(runtime`select * from src_pii.agency_ghl_contact_masking limit 1`), /permission denied/);
  });
  test('cannot forge the acting user through GUCs', async () => {
    const n = await runtime.begin(async (tx) => {
      await tx`select set_config('app.acting_user', ${OWNER}, true)`;
      const [r] = await tx`select count(*)::int as n from koup_data.clients`;
      return r!.n;
    });
    expect(n).toBe(0);
  });
});

describe('masking', () => {
  test('message bodies contain no emails, phone numbers or contact names', async () => {
    const t = await newToken({ scope: [roster[0]!.client_id] });
    const rows = await runtime.begin(async (tx) => {
      await tx`select set_config('app.run_token', ${t}, true)`;
      return tx`select body_masked from koup_data.messages where client_id = ${roster[0]!.client_id} and date_added >= '2026-11-01' and date_added < '2026-12-12' and body_masked is not null limit 3000`;
    });
    expect(rows.length).toBeGreaterThan(100);
    const pii = await admin.begin(async (tx) => {
      await tx`set local role koup_agents_owner`;
      return tx`select full_name from src_pii.agency_ghl_contact_masking m join src.agency_integration_mapping i on i.id = m.integration_mapping_id where i.client_id = ${roster[0]!.client_id} limit 200`;
    });
    const names = new Set(pii.flatMap((p) => String(p.full_name ?? '').split(/\s+/).filter((w) => w.length >= 3).map((w) => w.toLowerCase())));
    let masked = 0;
    for (const r of rows) {
      const b = String(r.body_masked);
      expect(b).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      expect(b).not.toMatch(/\+?\d[\d\s().-]{6,}\d/);
      for (const w of b.toLowerCase().split(/[^a-z]+/)) expect(names.has(w)).toBe(false);
      if (/\[(email|phone|name)\]/.test(b)) masked++;
    }
    expect(masked).toBeGreaterThan(0);
  });
  test('contacts expose no personal columns', async () => {
    const cols = await admin`select table_name, column_name from information_schema.columns where table_schema = 'koup_data' order by 1`;
    const names = cols.map((c) => String(c.column_name));
    for (const bad of ['email', 'phone', 'full_name', 'first_name', 'last_name', 'raw_payload', 'contact_external_id', 'external_user_id', 'contact_name']) expect(names).not.toContain(bad);
    expect(cols.filter((c) => c.table_name === 'messages').map((c) => c.column_name)).not.toContain('body');
  });
});

describe('pushdown', () => {
  test('the client filter is part of the remote SQL', async () => {
    const plan = await api.begin(async (tx) => {
      await tx`select set_config('app.acting_user', ${OWNER}, true)`;
      const rows = await tx.unsafe(`explain (verbose, costs off) select sum(spend) from koup_data.ad_daily where client_id = '${roster[0]!.client_id}'::uuid and date between '2026-12-01' and '2026-12-11'`);
      return rows.map((r) => String(r['QUERY PLAN'])).join('\n');
    });
    expect(plan).toContain('Foreign Scan');
    const remote = /Remote SQL: (.*)/.exec(plan)?.[1] ?? '';
    expect(remote).toMatch(/client_id = /);
    expect(remote).toMatch(/source_account_id = ANY/);
    expect(remote).toMatch(/date/);
  });
});

describe('api role', () => {
  test('acting user and client scope narrow the views', async () => {
    const n = await api.begin(async (tx) => {
      await tx`select set_config('app.acting_user', ${OWNER}, true)`;
      await tx`select set_config('app.client_scope', ${`{${roster[1]!.client_id}}`}, true)`;
      const [r] = await tx`select count(*)::int as n from koup_data.clients`;
      return r!.n;
    });
    expect(n).toBe(1);
    const none = await api`select count(*)::int as n from koup_data.clients`;
    expect(none[0]!.n).toBe(0);
  });
  test('the api role cannot write source tables', async () => {
    await fails(Promise.resolve(api`insert into src.client (id) values (gen_random_uuid())`));
  });
});

describe('idempotency', () => {
  test('migrate and seed can run again without changing the data', async () => {
    const before = await admin`select (select count(*) from app.agent)::int as agents, (select count(*) from app.client_roster)::int as roster, (select count(*) from app.user_client_access)::int as access, (select count(*) from app.agent_tool)::int as tools`;
    for (const script of ['migrate', 'seed']) {
      const p = Bun.spawn([process.execPath, `${import.meta.dir}/../src/cli/${script}.ts`], { stdout: 'pipe', stderr: 'pipe' });
      expect(await p.exited).toBe(0);
    }
    const after = await admin`select (select count(*) from app.agent)::int as agents, (select count(*) from app.client_roster)::int as roster, (select count(*) from app.user_client_access)::int as access, (select count(*) from app.agent_tool)::int as tools`;
    expect(after[0]).toEqual(before[0]);
  }, 60_000);
});
