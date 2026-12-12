// bun run db:migrate: idempotent. Creates the database, roles, foreign server, then applies migrations/*.sql once
// and repeatable/*.sql on every run (all as koup_agents_owner). Never touches the source database.
import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { Sql } from 'postgres';
import { env } from '../env';
import { appDbName, superDb, waitFor } from '../connect';

const root = resolve(import.meta.dir, '../..');

const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const ident = (v: string) => `"${v.replace(/"/g, '""')}"`;

// Scope macros used by the view definitions (SPEC 4.5): evaluated once as an initplan, pushed down as $1::uuid[].
const S_CLIENTS = '((select app_private.acting_client_ids())::uuid[])';
const sourceIds = (operator: '=' | '<>') =>
  `((select array_agg(i.id) from app_private.connection_inventory i
     where i.client_id = any (${S_CLIENTS}) and i.available and i.platform ${operator} 'ghl')::uuid[])`;
const completeClients = (condition: 'c.bookings' | 'c.meta' | 'c.ads and c.bookings') =>
  `((select array_agg(c.client_id) from app_private.connection_coverage c
     where c.client_id = any (${S_CLIENTS}) and ${condition})::uuid[])`;
const expand = (sqlText: string) => sqlText
  .replace(/^\s*--.*$/gm, '')
  .replaceAll('{{S_CLIENTS}}', S_CLIENTS)
  .replaceAll('{{S_ACCOUNTS}}', sourceIds('<>'))
  .replaceAll('{{S_MAPPINGS}}', sourceIds('='))
  .replaceAll('{{S_BOOKINGS}}', completeClients('c.bookings'))
  .replaceAll('{{S_META}}', completeClients('c.meta'))
  .replaceAll('{{S_ATTRIBUTION}}', completeClients('c.ads and c.bookings'));

async function main() {
  await waitFor(() => superDb('postgres'), 'app database (run bun run db:up)');
  const apiPw = env('KOUP_API_DB_PASSWORD');
  const mcpPw = env('KOUP_MCP_DB_PASSWORD');
  const dbName = appDbName();

  // 1. Database and cluster roles.
  const admin = superDb('postgres');
  try {
    const [d] = await admin`select 1 from pg_database where datname = ${dbName}`;
    if (!d) await admin.unsafe(`create database ${ident(dbName)}`);
    const roleExists = async (r: string) => (await admin`select 1 from pg_roles where rolname = ${r}`).length > 0;
    if (!(await roleExists('koup_agents_owner'))) await admin.unsafe('create role koup_agents_owner nologin');
    if (!(await roleExists('koup_agents_api'))) await admin.unsafe('create role koup_agents_api login');
    if (!(await roleExists('koup_ai_runtime'))) await admin.unsafe('create role koup_ai_runtime login');
    await admin.unsafe(`alter role koup_agents_api with login password ${lit(apiPw)}`);
    await admin.unsafe(`alter role koup_ai_runtime with login password ${lit(mcpPw)}`);
    await admin.unsafe(`alter role koup_agents_api set statement_timeout = '60s'`);
    await admin.unsafe(`alter role koup_ai_runtime set statement_timeout = '45s'`);
    await admin.unsafe(`alter role koup_ai_runtime set idle_in_transaction_session_timeout = '60s'`);
  } finally {
    await admin.end();
  }

  // 2. Extensions, foreign server, user mapping, database privileges (superuser).
  const db = superDb(dbName);
  try {
    await db.unsafe('create extension if not exists pgcrypto');
    await db.unsafe('create extension if not exists postgres_fdw');
    await db.unsafe('grant usage on foreign data wrapper postgres_fdw to koup_agents_owner');
    await db.unsafe(`grant create, connect on database ${ident(dbName)} to koup_agents_owner`);
    await db.unsafe(`revoke connect on database ${ident(dbName)} from public`);
    await db.unsafe(`grant connect on database ${ident(dbName)} to koup_agents_api, koup_ai_runtime`);

    const host = env('KOUP_SOURCE_DB_HOST', '127.0.0.1');
    const port = env('KOUP_SOURCE_DB_PORT', '55441');
    const name = env('KOUP_SOURCE_DB_NAME', 'koup_platform_production_copy');
    const user = env('KOUP_SOURCE_DB_USER', 'koup_preflight');
    const password = env('KOUP_SOURCE_DB_PASSWORD', '');
    if (!password) console.warn('warning: KOUP_SOURCE_DB_PASSWORD is empty (see SPEC 4.3); foreign tables will not connect until it is set');
    const remoteOptions = '-c default_transaction_read_only=on -c statement_timeout=30000';
    const [srv] = await db`select 1 from pg_foreign_server where srvname = 'koup_copy'`;
    if (!srv) {
      await db.unsafe(`create server koup_copy foreign data wrapper postgres_fdw options (host ${lit(host)}, port ${lit(port)}, dbname ${lit(name)}, updatable 'false', fetch_size '2000', options ${lit(remoteOptions)})`);
    } else {
      await db.unsafe(`alter server koup_copy options (set host ${lit(host)}, set port ${lit(port)}, set dbname ${lit(name)}, set updatable 'false', set fetch_size '2000', set options ${lit(remoteOptions)})`);
    }
    await db.unsafe('grant usage on foreign server koup_copy to koup_agents_owner');
    const [um] = await db`select 1 from pg_user_mappings where srvname = 'koup_copy' and usename = 'koup_agents_owner'`;
    if (!um) await db.unsafe(`create user mapping for koup_agents_owner server koup_copy options (user ${lit(user)}, password ${lit(password)})`);
    else await db.unsafe(`alter user mapping for koup_agents_owner server koup_copy options (set user ${lit(user)}, set password ${lit(password)})`);

    await db.unsafe(`create table if not exists public.koup_migration (id text primary key, checksum text not null, applied_at timestamptz not null default now())`);

    // 3. One-time migrations, then repeatable files, each in its own transaction as koup_agents_owner.
    const files = (dir: string) => readdirSync(resolve(root, dir)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files('migrations')) {
      const [done] = await db`select 1 from public.koup_migration where id = ${f}`;
      if (done) continue;
      const text = readFileSync(resolve(root, 'migrations', f), 'utf8');
      await applyAsOwner(db, expand(text));
      await db`insert into public.koup_migration (id, checksum) values (${f}, ${createHash('sha256').update(text).digest('hex')})`;
      console.log(`migrate: applied ${f}`);
    }
    for (const f of files('repeatable')) {
      await applyAsOwner(db, expand(readFileSync(resolve(root, 'repeatable', f), 'utf8')));
      console.log(`migrate: reapplied ${f}`);
    }
    console.log('migrate: done');
  } finally {
    await db.end();
  }
}

async function applyAsOwner(db: Sql, text: string) {
  await db.begin(async (tx) => {
    await tx.unsafe('set local role koup_agents_owner');
    await tx.unsafe(text);
  });
}

await main();
