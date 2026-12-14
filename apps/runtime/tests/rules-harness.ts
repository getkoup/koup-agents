// Shared harness for knowledge.test.ts and rules.test.ts: synthetic in-memory
// PostgreSQL with every real migration, repeatable and grant, and the real
// signed-in router. No listener, worker, model or persistent database.
import { afterAll, beforeAll, expect, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { expandSql } from '../../../packages/db/src/expand-sql.ts';
import { createApp } from '../src/app.ts';
import { COOKIE, signSession } from '../src/api/http.ts';
import type { Config } from '../src/config.ts';
import * as database from '../src/db.ts';
import { FakeRunner } from '../src/runner/fake.ts';

export function rulesHarness() {
  const pg = new PGlite();
  const query = (conn: PGlite | Transaction) => Object.assign(async (parts: TemplateStringsArray, ...args: unknown[]) => {
    const text = parts.reduce((t, part, i) => t + '$' + i + part);
    return (await conn.query(text, args)).rows as Record<string, any>[];
  }, { json: JSON.stringify });
  const sql = Object.assign(query(pg), {
    begin: <T>(fn: (tx: database.Tx) => Promise<T>) => pg.transaction(conn => fn(query(conn) as unknown as database.Tx)),
  });
  const origin = 'http://127.0.0.1:4400';
  const cfg = { host: '127.0.0.1', port: 4410, corsOrigins: [origin], sessionSecret: crypto.randomUUID() } as Config;
  const app = createApp(cfg, new FakeRunner());
  const owner = crypto.randomUUID(), admin = crypto.randomUUID(), member = crypto.randomUUID();
  const legacyOwner = crypto.randomUUID(), holder = crypto.randomUUID(), outsider = crypto.randomUUID();
  const client = crypto.randomUUID(), second = crypto.randomUUID(), hidden = crypto.randomUUID();
  const SIGNED_AT = Date.now();
  let restore: () => void;

  beforeAll(async () => {
    const root = resolve(import.meta.dir, '../../../packages/db');
    await pg.exec(`create role koup_agents_api; create role koup_ai_runtime; create role koup_agents_owner;
      grant create on database postgres to koup_agents_owner; set role koup_agents_owner;`);
    for (const folder of ['migrations', 'repeatable']) {
      const dir = resolve(root, folder);
      for (const file of readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
        await pg.exec(expandSql(readFileSync(resolve(dir, file), 'utf8'))
          .replace(/create foreign table/gi, 'create table').replace(/server koup_copy options \([^;]+\)/gi, ''));
      }
    }
    await pg.exec('reset role; set role koup_agents_api');
    await sql`insert into app.client_roster(ordinal,client_id,name) values (1,${client},'Assigned'),(2,${second},'Second'),(3,${hidden},'PRIVATE client')`;
    // Owner; an Admin with the first client only; a member; an Owner role
    // without the kill switch; a kill-switch holder without the Owner role;
    // and an Admin with no client access.
    await sql`insert into app.app_user(id,handle,display_name,role,can_kill_switch,can_admin) values
      (${owner},'owner','Owner','owner',true,true), (${admin},'ops','Admin','ops_manager',false,true),
      (${member},'member','Member','account_manager',false,false), (${legacyOwner},'legacy','Legacy','owner',false,false),
      (${holder},'holder','Holder','ops_manager',true,false), (${outsider},'outsider','Outsider','ops_manager',false,true)`;
    await sql`insert into app.user_client_access values (${owner},${client}),(${owner},${second}),(${member},${client}),
      (${admin},${client}),(${holder},${client}),(${legacyOwner},${client})`;
    const pool = spyOn(database, 'db').mockReturnValue(sql as unknown as database.Sql);
    const out = spyOn(console, 'log').mockImplementation(() => {});
    restore = () => { pool.mockRestore(); out.mockRestore(); };
  }, 60_000);
  afterAll(async () => { restore?.(); await pg.close(); });

  const cookie = (actor: string) => COOKIE + '=' + signSession(cfg.sessionSecret, actor, SIGNED_AT);
  const handle = (actor: string | null, path: string, method = 'GET', body?: unknown) => app.handle(new Request(origin + '/api' + path, {
    method, headers: { ...(actor ? { cookie: cookie(actor) } : {}), 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), { requestIP: () => null, timeout() {} });
  async function call<T = any>(actor: string | null, path: string, status = 200, method = 'GET', body?: unknown): Promise<T> {
    const res = await handle(actor, path, method, body);
    const text = await res.text();
    expect(res.status, method + ' ' + path + ' ' + text).toBe(status);
    if (status === 200) expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(text).not.toContain('PRIVATE');
    return JSON.parse(text) as T;
  }
  /** A View as session (Owner previewing the member). */
  async function viewAs(): Promise<string> {
    const previewId = crypto.randomUUID();
    await sql`insert into app.support_preview(owner_id,user_id,id) values (${owner},${member},${previewId})`;
    return `${owner}:${member}:${previewId}`;
  }
  return { pg, sql, call, handle, viewAs, owner, admin, member, legacyOwner, holder, outsider, client, second, hidden };
}
