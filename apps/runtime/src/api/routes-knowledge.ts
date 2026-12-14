// Knowledge store API (build plan 3.6; W5). Reads: the Owner and Admins, for agency
// entries and their own clients. Writes (decision D4): the Owner for
// agency entries; the Owner or an Admin with access to that client for a
// client's entries. Locked entries mirror code and are never editable here.
// View as sessions are refused by the router for these paths.
import { z } from 'zod';
import { KNOWLEDGE_KINDS, type KnowledgeHistoryResponse, type KnowledgeListResponse, type SaveKnowledgeResponse, type User } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { db, type Q } from '../db.ts';
import { knowledgeEntry, knowledgeHead, knowledgeHistory, listKnowledge, StaleError, writeKnowledgeRevision } from '../knowledge.ts';
import { bad, forbidden, isUuid, notFound } from '../util.ts';
import { json } from './http.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Expected a UUID.');
const version = z.number().int().min(1).max(1_000_000);

const saveBody = z.object({
  entry_id: uuid.optional(), base_version: version.optional(), client_id: uuid.nullable().optional(),
  title: z.string().max(200), body: z.string().max(4000), kind: z.enum(KNOWLEDGE_KINDS), tags: z.array(z.string().max(64)).max(16),
}).strict();
const retireBody = z.object({ base_version: version.optional() }).strict();
const restoreBody = z.object({ version }).strict();

/**
 * Readers are the Owner and Admins (the people who may change something
 * here); members get 403. Returns the reader's clients, rechecked in the
 * database, never taken from the session alone.
 */
export async function readableClients(q: Q, user: User): Promise<string[]> {
  const [u] = await q`select role, can_kill_switch, can_admin, active from app.app_user where id=${user.id}`;
  if (!u?.active || u.role === 'system' || !((u.role === 'owner' && u.can_kill_switch) || u.can_admin)) {
    throw forbidden('Only the Owner or an Admin can open these settings.');
  }
  const rows = await q`select a.client_id from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
    where a.user_id=${user.id}`;
  return rows.map(r => r.client_id as string);
}

/**
 * D4 write check, rechecked against the database in the write transaction:
 * agency scope needs the Owner; a client's scope needs the Owner or an Admin,
 * either with access to that client.
 */
export async function requireScopeWriter(tx: Q, user: User, clientId: string | null, ownerOnly = false): Promise<void> {
  const [u] = await tx`select role, can_kill_switch, can_admin, active from app.app_user where id=${user.id} for share`;
  const owner = !!u?.active && u.role === 'owner' && !!u.can_kill_switch;
  const admin = !!u?.active && !!u.can_admin;
  if (clientId === null || ownerOnly) {
    if (!owner) throw forbidden(clientId === null ? 'Only the Owner can change agency-wide settings.' : 'Only the Owner can change this.');
  } else if (!owner && !admin) {
    throw forbidden('Only the Owner or an Admin can change client settings.');
  }
  if (clientId !== null) {
    const [access] = await tx`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
      where a.user_id=${user.id} and a.client_id=${clientId} for share of a`;
    if (!access) throw notFound('This client is unavailable.');
  }
}

export function staleResponse(e: unknown): Response {
  if (e instanceof StaleError) return json(e.body(), 409, NO_STORE);
  throw e;
}

async function readableEntry(q: Q, user: User, id: string) {
  const head = isUuid(id) ? await knowledgeHead(q, id) : undefined;
  if (!head || (head.client_id && !(await readableClients(q, user)).includes(head.client_id))) throw notFound('No such knowledge entry.');
  return head;
}

export const knowledgeRoutes: Route[] = [
  { method: 'GET', path: '/knowledge', auth: 'user', async handler(c) {
    const clientId = c.url.searchParams.get('client_id');
    const query = c.url.searchParams.get('q');
    if (query !== null && query.length > 200) throw bad('Search at most 200 characters.');
    const clients = await readableClients(db(), c.user);
    if (clientId !== null && (!isUuid(clientId) || !clients.includes(clientId))) throw notFound('This client is unavailable.');
    const entries = await listKnowledge(db(), clientId ? [clientId] : clients, { clientId, query });
    return json({ entries } satisfies KnowledgeListResponse, 200, NO_STORE);
  }},
  { method: 'GET', path: '/knowledge/:id/history', auth: 'user', async handler(c) {
    const head = await readableEntry(db(), c.user, c.params.id!);
    return json({ entryId: head.entry_id, revisions: await knowledgeHistory(db(), head.entry_id) } satisfies KnowledgeHistoryResponse, 200, NO_STORE);
  }},
  { method: 'POST', path: '/knowledge', auth: 'user', async handler(c) {
    const b = await c.body(saveBody);
    try {
      const entry = await db().begin(async tx => {
        // An update keeps the entry's scope; the scope decides who may write.
        const head = b.entry_id ? await knowledgeHead(tx, b.entry_id) : undefined;
        if (b.entry_id && !head) throw notFound('No such knowledge entry.');
        const clientId = head ? (head.client_id ?? null) : (b.client_id ?? null);
        if (head && b.client_id !== undefined && (b.client_id ?? null) !== clientId) throw bad('An entry cannot move between agency and client scope.');
        await requireScopeWriter(tx, c.user, clientId);
        const saved = await writeKnowledgeRevision(tx, {
          entryId: b.entry_id, baseVersion: b.base_version ?? null, clientId, title: b.title, body: b.body, kind: b.kind,
          tags: b.tags, origin: 'owner', authorId: c.user.id,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'knowledge_save', targetType: 'knowledge',
          targetId: saved.entryId, clientId, outcome: 'allowed', details: { version: saved.version } });
        return saved;
      });
      return json({ entry } satisfies SaveKnowledgeResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
  { method: 'POST', path: '/knowledge/:id/retire', auth: 'user', async handler(c) {
    const b = await c.body(retireBody);
    try {
      const entry = await db().begin(async tx => {
        const head = await knowledgeHead(tx, c.params.id!);
        if (!head) throw notFound('No such knowledge entry.');
        await requireScopeWriter(tx, c.user, head.client_id ?? null);
        if (head.locked) throw forbidden('This entry is locked: it mirrors code and changes only with the code.');
        if (head.status === 'retired') throw bad('This entry is already retired.');
        const saved = await writeKnowledgeRevision(tx, {
          entryId: head.entry_id, baseVersion: b.base_version ?? Number(head.version), clientId: head.client_id ?? null,
          title: head.title, body: head.body, kind: head.kind, tags: head.tags, status: 'retired', origin: 'owner', authorId: c.user.id,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'knowledge_retire', targetType: 'knowledge',
          targetId: saved.entryId, clientId: saved.clientId, outcome: 'allowed', details: { version: saved.version } });
        return saved;
      });
      return json({ entry } satisfies SaveKnowledgeResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
  { method: 'POST', path: '/knowledge/:id/restore', auth: 'user', async handler(c) {
    const b = await c.body(restoreBody);
    try {
      const entry = await db().begin(async tx => {
        const head = await knowledgeHead(tx, c.params.id!);
        if (!head) throw notFound('No such knowledge entry.');
        await requireScopeWriter(tx, c.user, head.client_id ?? null);
        if (head.locked) throw forbidden('This entry is locked: it mirrors code and changes only with the code.');
        const [old] = await tx`select * from app.knowledge_revision where entry_id=${head.entry_id} and version=${b.version}`;
        if (!old) throw notFound('No such version.');
        if (Number(old.version) === Number(head.version)) throw bad('That version is already current.');
        const from = knowledgeEntry(old);
        const saved = await writeKnowledgeRevision(tx, {
          entryId: from.entryId, baseVersion: Number(head.version), clientId: from.clientId, title: from.title, body: from.body,
          kind: from.kind, tags: from.tags, status: from.status, origin: 'owner', authorId: c.user.id, restoredVersion: from.version,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'knowledge_restore', targetType: 'knowledge',
          targetId: saved.entryId, clientId: saved.clientId, outcome: 'allowed', details: { version: saved.version, restored: from.version } });
        return saved;
      });
      return json({ entry } satisfies SaveKnowledgeResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
];
