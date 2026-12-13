// @koup-agents/db: typed data access for the runtime and API (SPEC section 1, "Data-access exports").
import { randomBytes, createHash } from 'node:crypto';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import type { AccessLevel, AgentId } from '@koup-agents/contracts';
import { env } from './env';

export type { Sql, TransactionSql };
/** Anything that can run tagged queries: the pool or a transaction. */
export type Db = Sql | TransactionSql;

let api: Sql | undefined;

/** Pooled postgres.js client connected as koup_agents_api (KOUP_DATABASE_URL). */
export function apiDb(): Sql {
  if (!api) {
    api = postgres(env('KOUP_DATABASE_URL'), {
      max: 10, onnotice: () => {}, idle_timeout: 30, connect_timeout: 10,
      // Return bigint and numeric as strings (postgres.js default); the runtime parses what it needs.
    });
  }
  return api;
}

/** The shared pool. Connects lazily on first query. */
export const sql: Sql = new Proxy((() => {}) as unknown as Sql, {
  apply: (_t, _this, args) => (apiDb() as unknown as (...a: unknown[]) => unknown)(...args),
  get: (_t, prop) => {
    const target = apiDb() as unknown as Record<string | symbol, unknown>;
    const v = target[prop];
    return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
  },
}) as Sql;

/**
 * Run `fn` in a transaction with the acting identity set locally (app.acting_user / app.client_scope).
 * koup_data views then return only that user's clients, narrowed to `clientScope` when given.
 */
export async function withActingUser<T>(userId: string, clientScope: string[] | null, fn: (tx: TransactionSql) => Promise<T>): Promise<T> {
  return (await apiDb().begin(async (tx) => {
    await tx`select set_config('app.acting_user', ${userId}, true), set_config('app.client_scope', ${clientScope !== null ? `{${clientScope.join(',')}}` : ''}, true)`;
    return fn(tx);
  })) as T;
}

/** sha256(utf8(token)), the value stored in app.run_token.token_hash. */
export function hashRunToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export interface RunTokenParams {
  runId: string; cardId: string; agentId: string; userId: string; clientScope: string[] | null; conversationId: string | null; ttlSeconds: number;
}

/** Issue a run token ("kat_" + 43 base64url chars). Only the hash is stored. */
export async function issueRunToken(tx: Db, p: RunTokenParams): Promise<string> {
  const token = 'kat_' + randomBytes(32).toString('base64url');
  const q = tx as Sql;
  await q`insert into app.run_token (token_hash, run_id, card_id, agent_id, user_id, client_scope, conversation_id, expires_at)
          values (${hashRunToken(token)}, ${p.runId}, ${p.cardId}, ${p.agentId}, ${p.userId}, ${p.clientScope}::uuid[], ${p.conversationId},
                  now() + make_interval(secs => ${p.ttlSeconds}))`;
  return token;
}

/** Revoke the token of a run (idempotent). */
export async function revokeRunToken(tx: Db, runId: string): Promise<void> {
  const q = tx as Sql;
  await q`update app.run_token set revoked_at = now() where run_id = ${runId} and revoked_at is null`;
}

/** Client ids the user may see, in roster order. */
export async function clientIdsForUser(tx: Db, userId: string): Promise<string[]> {
  const q = tx as Sql;
  const rows = await q<{ client_id: string }[]>`
    select uca.client_id from app.user_client_access uca join app.client_roster r on r.client_id = uca.client_id
    where uca.user_id = ${userId} order by r.ordinal`;
  return rows.map((r) => r.client_id);
}

/** The user's level (0 none, 1 ask, 2 ask+assign) for the access group of an agent. Agents without a group return 0. */
export async function agentLevel(tx: Db, userId: string, agentId: AgentId): Promise<AccessLevel> {
  const q = tx as Sql;
  const rows = await q<{ level: number }[]>`
    select app_private.agent_level(${userId}, ${agentId}) as level`;
  return (rows[0]?.level ?? 0) as AccessLevel;
}

/**
 * Complete a follow-up card the same way the complete_follow_up tool does, for a human (POST /cards/:id/follow-up-outcome).
 * Returns the id of the card it handed off to, or null.
 */
export async function recordFollowUpOutcome(
  tx: Db, p: { cardId: string; verdict: 'helped' | 'not_helping' | 'inconclusive_no_data'; evidence: string; clientMessage?: string | null; userId: string },
): Promise<string | null> {
  const q = tx as Sql;
  const [row] = await q<{ r: { handoff_card_id: string | null } }[]>`
    select app_private.follow_up_outcome(${p.cardId}, ${p.verdict}, ${p.evidence}, ${p.clientMessage ?? null}, 'user', ${p.userId}) as r`;
  return row?.r.handoff_card_id ?? null;
}

export { creativeReport } from './creative';
export { bookingCounts } from './booking-counts';
export { metaReportScope, metaSpendCurrency, MetaSpendError } from './meta-report';

export { bookingOverview, uploadOverview, bookingRecords, uploadRecords } from './workspace';
export { maskDigits } from './mask';
export { entityRecords } from './entities';
