// bun run db:fixture: prepare the synthetic source (SPEC 4.6). Start the container first:
//   docker compose -f compose.yaml --profile fixture up -d koup-agents-fixture-src
// Idempotent: the data is generated once; delete the volume koup_agents_fixture to regenerate.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '../env';
import { fixtureDb, waitFor, FIXTURE_DB } from '../connect';

const dir = resolve(import.meta.dir, '../../fixture');

await waitFor(fixtureDb, 'fixture source (port 55451); run: docker compose -f compose.yaml --profile fixture up -d koup-agents-fixture-src');
const db = fixtureDb();
try {
  const [{ exists }] = await db<{ exists: boolean }[]>`select to_regclass('public.client') is not null as exists`;
  if (!exists) {
    const schemaSql = readFileSync(resolve(dir, 'schema.sql'), 'utf8');
    console.log('fixture: generating 60 clients x 90 days (this takes a little while)');
    const t = Date.now();
    const dataSql = readFileSync(resolve(dir, 'data.sql'), 'utf8');
    await db.begin(async (tx) => { await tx.unsafe(schemaSql); await tx.unsafe(dataSql); });
    console.log(`fixture: data generated in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  } else {
    console.log('fixture: data already present');
  }
  await db.unsafe(readFileSync(resolve(dir, 'uploads.sql'), 'utf8'));
  await db.unsafe(readFileSync(resolve(dir, 'reporting.sql'), 'utf8'));
  // The reader mirrors the SELECT-only login the real copy will provide (spec 4.3).
  const password = env('KOUP_SOURCE_DB_PASSWORD');
  const user = env('KOUP_SOURCE_DB_USER', 'fixture_reader');
  if (user !== 'fixture_reader') throw new Error('Fixture mode expects KOUP_SOURCE_DB_USER=fixture_reader');
  const [role] = await db`select 1 from pg_roles where rolname = 'fixture_reader'`;
  if (!role) await db.unsafe(`create role fixture_reader login`);
  await db.unsafe(`alter role fixture_reader with login password '${password.replace(/'/g, "''")}'`);
  await db.unsafe(`alter role fixture_reader set default_transaction_read_only = on`);
  await db.unsafe(`grant connect on database ${FIXTURE_DB} to fixture_reader`);
  await db.unsafe(`grant usage on schema public to fixture_reader`);
  await db.unsafe(`grant select on all tables in schema public to fixture_reader`);
  const counts = await db`select (select count(*) from client) as clients, (select count(*) from agency_ad_performance_daily) as perf,
    (select count(*) from agency_ghl_contact) as contacts, (select count(*) from agency_ghl_analytics_message) as messages,
    (select count(*) from agency_ghl_appointment) as appointments, (select max(date) from agency_ad_performance_daily) as last_day`;
  console.log('fixture ready', JSON.stringify(counts[0]));
} finally {
  await db.end();
}
