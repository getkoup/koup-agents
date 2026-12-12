import postgres, { type Sql, type TransactionSql } from 'postgres';
import { ToolError } from './errors';

export type Tx = TransactionSql;

let client: Sql | null = null;
let token = '';

export function configure(url: string, runToken: string): void {
  token = runToken;
  client = postgres(url, { max: 2, idle_timeout: 30, connect_timeout: 10, onnotice: () => {}, prepare: false });
}

function pg(): Sql {
  if (!client) throw new ToolError('TOKEN_INVALID', 'The server is not configured.');
  return client;
}

/** One tool call: begin; set local app.run_token; ...; commit. */
export async function withToken<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  return pg().begin(async (tx) => {
    await tx`select set_config('app.run_token', ${token}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

export async function callFn(tx: Tx, name: string, args: unknown): Promise<any> {
  if (!/^[a-z_]+$/.test(name)) throw new ToolError('INVALID', 'Bad function name.');
  const rows = await tx.unsafe(`select app_mcp.${name}($1::text::jsonb) as r`, [JSON.stringify(args ?? {})]);
  return rows[0]?.r;
}

export async function closeDb(): Promise<void> {
  await client?.end({ timeout: 2 });
}
