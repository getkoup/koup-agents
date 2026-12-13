// bun run db:verify-source: checks the foreign tables against the source and the scoped views.
//  1. probe the declared columns server-side for every foreign table (owner role).
//  2. one scoped count per koup_data view (as koup_agents_api, acting as the Owner user).
//  3. a count-only probe for the contact location keys (assumption [A]); no personal values are read out.
// Must pass before seeding. Exit code 1 on any failure.
import postgres from 'postgres';
import { env } from '../env';
import { appDbName, appDbPort, superDb, waitFor } from '../connect';
import { userId } from '../seed-data';

await waitFor(() => superDb(appDbName()), 'app database (run bun run db:up and db:migrate)');
const db = superDb(appDbName());
let failures = 0;
const fail = (msg: string) => { failures++; console.error(`FAIL ${msg}`); };

try {
  const src = `${env('KOUP_SOURCE_DB_HOST', '127.0.0.1')}:${env('KOUP_SOURCE_DB_PORT', '55441')}/${env('KOUP_SOURCE_DB_NAME', 'koup_platform_production_copy')} as ${env('KOUP_SOURCE_DB_USER', 'koup_preflight')}`;
  console.log(`source: ${src}`);

  // 1. Foreign tables.
  const tables = await db<{ schema: string; name: string }[]>`
    select n.nspname as schema, c.relname as name from pg_foreign_table ft join pg_class c on c.oid = ft.ftrelid
    join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('src', 'src_pii') order by 1, 2`;
  const colsOf = async (schema: string, name: string) =>
    (await db<{ attname: string }[]>`select attname from pg_attribute where attrelid = ${`${schema}.${name}`}::regclass and attnum > 0 and not attisdropped order by attnum`).map((r) => r.attname);
  // An optional Square permission gap must not take down all reporting. Missing
  // relations/columns and failures on required sources still fail verification.
  const square = new Set(['agency_square_connection','agency_square_location','agency_square_payment','agency_square_refund']);
  const ident = (s:string) => `"${s.replaceAll('"','""')}"`;
  for (const t of tables) {
    const optional = t.schema === 'src' && square.has(t.name);
    const cols = await colsOf(t.schema, t.name);
    // A zero-row plan never opens a remote cursor. Check each declared column
    // while returning only a boolean to this CLI, even on masking tables.
    const probe = (columns: string[]) => `select row(${columns.map(ident).join(', ')}) is null
      from ${ident(t.schema)}.${ident(t.name)} limit 1`;
    const q = probe(cols);
    try {
      await db.begin(async (tx) => { await tx.unsafe('set local role koup_agents_owner'); await tx.unsafe(q); });
      console.log(`ok   ${t.schema}.${t.name} (${cols.length} columns)`);
    } catch (err) {
      if (optional && err instanceof postgres.PostgresError && err.code === '42501') {
        console.warn(`WARN ${t.name}: Square source access required. Collections unavailable.`);
        continue;
      }
      const missing: string[] = [];
      for (const c of cols) {
        try { await db.begin(async (tx) => { await tx.unsafe('set local role koup_agents_owner'); await tx.unsafe(probe([c])); }); }
        catch { missing.push(c); }
      }
      fail(`${t.schema}.${t.name}: ${missing.length ? `unavailable columns: ${missing.join(', ')}` : 'source probe failed'}`);
    }
  }
  for (const name of square) {
    if (!tables.some(t => t.schema === 'src' && t.name === name)) fail(`missing foreign table src.${name}`);
  }
  if (tables.length !== 33) fail(`expected 33 foreign tables (18 agency, 9 Agent 1, 4 Square, 2 masking), found ${tables.length}`);

  // 2. Scoped views, as the API role acting as the Owner.
  const api = postgres({ host: '127.0.0.1', port: appDbPort(), database: appDbName(), username: 'koup_agents_api', password: env('KOUP_API_DB_PASSWORD'), max: 1, onnotice: () => {} });
  try {
    const owner = userId(1);
    const views = (await api<{ table_name: string }[]>`select table_name from information_schema.views where table_schema = 'koup_data' order by 1`).map((r) => r.table_name);
    const hasClientCol = async (tx: typeof api, v: string) => (await tx`select 1 from information_schema.columns where table_schema = 'koup_data' and table_name = ${v} and column_name = 'client_id'`).length > 0;
    for (const v of views) {
      try {
        const n = await api.begin(async (tx) => {
          await tx`select set_config('app.acting_user', ${owner}, true)`;
          const [{ id }] = await tx<{ id: string | null }[]>`select (select uca.client_id from app.user_client_access uca join app.client_roster r on r.client_id = uca.client_id where uca.user_id = ${owner} order by r.ordinal limit 1) as id`;
          if (id && (await hasClientCol(tx as unknown as typeof api, v))) {
            if (v === 'messages') {
              const [{ count }] = await tx<{ count: string }[]>`select count(*) from koup_data.messages where client_id = ${id} and date_added >= '2000-01-01' and date_added < '2100-01-01'`;
              return Number(count);
            }
            const [{ count }] = await tx.unsafe<{ count: string }[]>(`select count(*) from koup_data.${v} where client_id = $1`, [id]);
            return Number(count);
          }
          const [{ count }] = await tx.unsafe<{ count: string }[]>(`select count(*) from (select 1 from koup_data.${v} limit 1) x`);
          return Number(count);
        });
        console.log(`ok   koup_data.${v}: ${n} rows${n === 0 ? ' (0 rows: expected only before the roster is seeded)' : ''}`);
      } catch (err) {
        fail(`koup_data.${v}: ${(err as Error).message}`);
      }
    }
  } finally {
    await api.end();
  }

  // 3. Location keys in the contact payload (assumption [A]): counts only.
  try {
    const [r] = await db.begin(async (tx) => {
      await tx.unsafe('set local role koup_agents_owner');
      return tx<{ total: string; with_city: string; with_state: string; with_country: string }[]>`
        select count(*) as total, count(*) filter (where nullif(btrim(raw_payload ->> 'city'), '') is not null) as with_city,
               count(*) filter (where nullif(btrim(raw_payload ->> 'state'), '') is not null) as with_state,
               count(*) filter (where nullif(btrim(raw_payload ->> 'country'), '') is not null) as with_country
        from (select raw_payload from src_pii.agency_ghl_contact_masking limit 1000) s`;
    });
    console.log(`info contact payload sample: ${r.total} contacts, city ${r.with_city}, state ${r.with_state}, country ${r.with_country}`);
    if (Number(r.total) > 0 && Number(r.with_city) === 0) console.warn('WARN no contact has a city key: lead_quality.out_of_area will return null with data_gap (SPEC 4.4)');
  } catch (err) {
    fail(`contact location probe: ${(err as Error).message}`);
  }
} finally {
  await db.end();
}

if (failures) { console.error(`verify-source: ${failures} problem(s). For missing columns marked (+) see packages/db/SOURCE_NOTES.md`); process.exit(1); }
console.log('verify-source: ok');
