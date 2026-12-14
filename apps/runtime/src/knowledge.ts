// Knowledge store (build plan 3.1, 3.6; W5). Versioned entries, agency-wide or
// for one client. W4 reads pinned titles for prompt layer L4; W6 writes approved
// proposals through writeKnowledgeRevision. The routes in
// api/routes-knowledge.ts decide who may write; this module only validates and
// writes in the caller's transaction.
import { randomUUID } from 'node:crypto';
import { KNOWLEDGE_KINDS, type KnowledgeEntry, type KnowledgeKind, type StaleConflict } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { bad, forbidden, HttpError, isoReq, isUuid, notFound, type Row } from './util.ts';
import { assertGuidanceLint, lintKnowledge } from './prompt/lint.ts';

export interface WriteKnowledgeRevision {
  /** Omit to create a new entry. */
  entryId?: string;
  /** Required for an update or retire; a different head → HttpError 'conflict' (409). */
  baseVersion?: number | null;
  clientId: string | null;
  title: string;
  body: string;
  kind: KnowledgeKind;
  tags: string[];
  status?: 'active' | 'retired';
  /** 'owner', 'seed', 'code:<commit>/<path>:<lines>' or 'learning:<proposal id>'. */
  origin: string;
  authorId: string | null;
  restoredVersion?: number | null;
}

export const KNOWLEDGE_TITLE_MAX = 120;
export const KNOWLEDGE_BODY_MAX = 2000;
export const KNOWLEDGE_TAGS_MAX = 8;
export const KNOWLEDGE_HISTORY_LIMIT = 50;
export const KNOWLEDGE_LIST_LIMIT = 200;
const TAG_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ORIGIN_RE = /^(seed|code:[^ ]+|owner|learning:[0-9a-f-]{36})$/;

/** A stale base version. Still an HttpError 'conflict' (409) for W6; routes render it as StaleConflict. */
export class StaleError extends HttpError {
  constructor(message: string, readonly currentVersion: number | null, readonly diff?: string) {
    super('conflict', message);
  }
  body(): StaleConflict {
    return { error: { code: 'conflict', message: this.message }, currentVersion: this.currentVersion, ...(this.diff ? { diff: this.diff } : {}) };
  }
}

export function knowledgeEntry(row: Row): KnowledgeEntry {
  return {
    entryId: row.entry_id, version: Number(row.version), clientId: row.client_id ?? null, title: row.title, body: row.body,
    tags: [...(row.tags ?? [])], kind: row.kind, status: row.status, locked: !!row.locked, origin: row.origin,
    restoredVersion: row.restored_version == null ? null : Number(row.restored_version), authorId: row.author_id ?? null,
    createdAt: isoReq(row.created_at),
  };
}

/** Normalised tags: lower case, unique, at most 8, each 1-32 of [a-z0-9_-]. */
export function normaliseTags(tags: string[]): string[] {
  const out = [...new Set(tags.map(t => t.trim().toLowerCase()).filter(Boolean))];
  if (out.length > KNOWLEDGE_TAGS_MAX) throw bad(`Use at most ${KNOWLEDGE_TAGS_MAX} tags.`);
  for (const t of out) if (!TAG_RE.test(t)) throw bad('Tags use lower-case letters, digits, "-" and "_" only (at most 32).');
  return out;
}

const lock = (tx: Q, entryId: string) => tx`select pg_advisory_xact_lock(hashtextextended(${'knowledge:' + entryId}, 0))`;

export async function knowledgeHead(q: Q, entryId: string): Promise<Row | undefined> {
  if (!isUuid(entryId)) return undefined;
  const [row] = await q`select * from app.knowledge_head where entry_id=${entryId}`;
  return row;
}

/** Validates, refuses locked entries, checks baseVersion and inserts the next version in the caller's transaction. */
export async function writeKnowledgeRevision(tx: Q, input: WriteKnowledgeRevision): Promise<KnowledgeEntry> {
  const title = input.title.trim();
  if (title.length < 3 || title.length > KNOWLEDGE_TITLE_MAX) throw bad(`Title must be 3 to ${KNOWLEDGE_TITLE_MAX} characters.`);
  if (input.body.trim().length < 1 || input.body.length > KNOWLEDGE_BODY_MAX) throw bad(`Body must be 1 to ${KNOWLEDGE_BODY_MAX} characters.`);
  if (!KNOWLEDGE_KINDS.includes(input.kind)) throw bad('Choose a knowledge kind.');
  if (!ORIGIN_RE.test(input.origin)) throw bad('Unknown origin.');
  if (input.clientId !== null && !isUuid(input.clientId)) throw bad('Choose a client.');
  const tags = normaliseTags(input.tags);
  const status = input.status ?? 'active';
  // Only an active entry is searched or pinned; retiring keeps the old text and must stay possible.
  if (status === 'active') assertGuidanceLint('knowledge entry', lintKnowledge({ title, body: input.body }));

  let entryId = input.entryId;
  let version = 1;
  if (entryId) {
    if (!isUuid(entryId)) throw notFound('No such knowledge entry.');
    await lock(tx, entryId);
    const head = await knowledgeHead(tx, entryId);
    if (!head) throw notFound('No such knowledge entry.');
    if (head.locked) throw forbidden('This entry is locked: it mirrors code and changes only with the code.');
    if ((head.client_id ?? null) !== input.clientId) throw bad('An entry cannot move between agency and client scope.');
    if (input.baseVersion == null) throw bad('base_version is required to change an entry.');
    if (Number(head.version) !== input.baseVersion) {
      throw new StaleError('This entry changed since you opened it.', Number(head.version));
    }
    version = Number(head.version) + 1;
  } else {
    if (input.baseVersion != null) throw bad('base_version is only for an existing entry.');
    entryId = randomUUID();
  }
  if (input.clientId) {
    const [client] = await tx`select 1 from app.client_roster where client_id=${input.clientId}`;
    if (!client) throw notFound('This client is unavailable.');
  }
  const [row] = await tx`insert into app.knowledge_revision(entry_id,version,client_id,title,body,tags,kind,status,locked,origin,
      restored_version,author_id)
    values (${entryId},${version},${input.clientId},${title},${input.body},${tags}::text[],${input.kind},${status},false,
      ${input.origin},${input.restoredVersion ?? null},${input.authorId})
    returning *`;
  return knowledgeEntry(row!);
}

/** Prompt layer L4: up to `limit` titles of active entries tagged 'pinned' (agency-wide, plus the client's if given). */
export async function pinnedKnowledgeForPrompt(q: Q, clientId: string | null, limit = 10): Promise<Array<{ id: string; title: string }>> {
  const rows = await q`select entry_id, title from app.knowledge_head
    where status='active' and 'pinned' = any(tags) and (client_id is null or client_id = ${clientId}::uuid)
    order by client_id is null, title, entry_id limit ${Math.max(0, Math.min(limit, 50))}`;
  return rows.map(r => ({ id: r.entry_id as string, title: r.title as string }));
}

/** Active and retired heads visible to the reader: agency rows plus the given clients' rows, optionally full-text filtered. */
export async function listKnowledge(q: Q, clientIds: string[], filter: { clientId?: string | null; query?: string | null }): Promise<KnowledgeEntry[]> {
  const only = filter.clientId ?? null;
  const text = filter.query?.trim() || null;
  const rows = await q`select h.* from app.knowledge_head h
    where (h.client_id is null or h.client_id = any(${clientIds}::uuid[]))
      and (${only}::uuid is null or h.client_id is null or h.client_id = ${only}::uuid)
      and (${text}::text is null or h.search @@ websearch_to_tsquery('english', ${text}::text)
        or strpos(lower(h.title), lower(${text}::text)) > 0)
    order by case when ${text}::text is null then 0
        else ts_rank_cd(h.search, websearch_to_tsquery('english', ${text}::text)) end desc,
      h.status, h.client_id nulls first, h.title, h.entry_id
    limit ${KNOWLEDGE_LIST_LIMIT}`;
  return rows.map(knowledgeEntry);
}

export async function knowledgeHistory(q: Q, entryId: string): Promise<KnowledgeEntry[]> {
  const rows = await q`select * from app.knowledge_revision where entry_id=${entryId}
    order by version desc limit ${KNOWLEDGE_HISTORY_LIMIT}`;
  return rows.map(knowledgeEntry);
}
