// Lists prompt, knowledge, rule and learning-proposal changes made after a
// timestamp (plan 8, rollback), so an Owner can re-enter what matters after a
// rollback to the legacy rule tables. Read-only: one READ ONLY transaction as
// koup_agents_api, no writes, no migrations.
//
//   bun scripts/intelligence-changes-since.ts 2026-12-14T09:00:00Z [--json]
import { apiDb } from '../packages/db/src/index.ts';

export interface Change {
  table: 'prompt_revision' | 'knowledge_revision' | 'business_rule_revision' | 'learning_proposal';
  key: string; client_id: string | null; version: number | null; status: string; title: string;
  author_id: string | null; created_at: string;
}

type Query = (parts: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, any>[]>;

/** Every revision or proposal created after `since`, oldest first. */
export async function changesSince(q: Query, since: string): Promise<Change[]> {
  const rows = await q`
    select 'prompt_revision' as "table", target as key, null::uuid as client_id, version, 'active' as status,
      coalesce(note, '') as title, author_id, created_at
    from app.prompt_revision where created_at > ${since}::timestamptz
    union all
    select 'knowledge_revision', entry_id::text, client_id, version, status, title, author_id, created_at
    from app.knowledge_revision where created_at > ${since}::timestamptz
    union all
    select 'business_rule_revision', rule_key, client_id, version, status, title, author_id, created_at
    from app.business_rule_revision where created_at > ${since}::timestamptz
    union all
    select 'learning_proposal', coalesce(target_key, target || ':' || action), client_id, base_version, status,
      left(reason, 120), proposed_for_user_id, created_at
    from app.learning_proposal where created_at > ${since}::timestamptz
    order by created_at, 1, 2`;
  return rows.map(r => ({ ...r, version: r.version === null ? null : Number(r.version),
    created_at: new Date(r.created_at).toISOString() }) as Change);
}

export function formatChanges(changes: Change[]): string {
  if (!changes.length) return 'No prompt, knowledge, rule or proposal changes after that time.';
  return changes.map(c => [c.created_at, c.table, c.key, c.client_id ?? 'agency', c.version === null ? '-' : 'v' + c.version,
    c.status, JSON.stringify(c.title)].join('  ')).join('\n');
}

if (import.meta.main) {
  const [since, flag] = process.argv.slice(2);
  if (!since || Number.isNaN(Date.parse(since)) || (flag !== undefined && flag !== '--json')) {
    console.error('Use bun scripts/intelligence-changes-since.ts <ISO timestamp> [--json]');
    process.exit(2);
  }
  const db = apiDb();
  try {
    const changes = await db.begin('read only', tx => changesSince(tx as unknown as Query, new Date(since).toISOString()));
    console.log(flag === '--json' ? JSON.stringify(changes, null, 2) : formatChanges(changes));
  } finally {
    await db.end();
  }
}
