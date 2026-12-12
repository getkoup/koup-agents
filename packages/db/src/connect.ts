import postgres, { type Sql } from 'postgres';
import { env } from './env';

export const FIXTURE_DB = 'koup_fixture_source';
export const FIXTURE_PORT = 55451;

export function appDbName(): string {
  return 'koup_agents';
}
export function appDbPort(): number {
  return Number(env('KOUP_DB_PORT', '55450'));
}

/** Superuser connection to the app database container (migrations and seed only). */
export function superDb(database = appDbName(), opts: { max?: number } = {}): Sql {
  return postgres({
    host: '127.0.0.1', port: appDbPort(), database, username: 'postgres',
    password: env('KOUP_DB_SUPERUSER_PASSWORD'), max: opts.max ?? 1,
    onnotice: () => {}, connect_timeout: 10,
  });
}

/** Superuser connection to the fixture source container. */
export function fixtureDb(): Sql {
  return postgres({
    host: '127.0.0.1', port: FIXTURE_PORT, database: FIXTURE_DB, username: 'postgres',
    password: env('KOUP_DB_SUPERUSER_PASSWORD'), max: 1, onnotice: () => {}, connect_timeout: 10,
  });
}

export async function waitFor(connect: () => Sql, label: string, seconds = 60): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  let last: unknown;
  while (Date.now() < deadline) {
    const db = connect();
    try {
      await db`select 1`;
      await db.end();
      return;
    } catch (err) {
      last = err;
      await db.end({ timeout: 1 }).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(`${label} not reachable after ${seconds}s`, { cause: last });
}
