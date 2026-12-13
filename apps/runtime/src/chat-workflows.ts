// Owner management of chat workflows: list a scope, read one workflow's
// history, preview an exact change and publish it with an explicit,
// server-signed approval. A workflow is a canonical question and advisory
// instructions. Nothing here reads source data, chats or examples, runs a
// model, or evaluates the instructions. Phrases and instructions never reach
// URLs, audit details, logs or error messages.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  WORKFLOW_HISTORY_LIMIT, WORKFLOW_INSTRUCTIONS_MAX, WORKFLOW_PHRASE_MAX, WORKFLOW_SCOPE_LIMIT,
  effectiveWorkflow, workflowPhrase,
  type EffectiveWorkflow, type User, type WorkflowDraft, type WorkflowHead, type WorkflowHistory,
  type WorkflowList, type WorkflowPreview,
} from '@koup-agents/contracts';
import { audit } from './audit.ts';
import type { Q } from './db.ts';
import { bad, conflict, forbidden, isoReq, notFound, type Row } from './util.ts';

export const CONFIRMATION_TTL_MS = 15 * 60_000;
export const REMOVAL_LIMIT = 20;
const MAX_VERSION = 1_000_000;
const DOMAIN = 'koup-agents/chat-workflow-confirmation/v1';
// One lock for every workflow write, so first writes, agency/client pairs and
// the per-scope limit serialize and each recheck sees the other's commit.
const LOCK = 'app.chat_workflow_revision';
const CHANGED = 'Chat workflows changed. Reopen to review the latest version.';

// Lone surrogates and private-use characters are refused as well as controls.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u;
export const isCanonicalPhrase = (s: string) =>
  s.length <= WORKFLOW_PHRASE_MAX && !/\p{Cs}|\p{Co}/u.test(s) && workflowPhrase(s) === s;
/** Plain advisory text: trimmed, NFC, LF line breaks only, no hidden characters. */
export const isValidInstructions = (s: string) =>
  s.length >= 1 && s.length <= WORKFLOW_INSTRUCTIONS_MAX && s === s.trim()
  && s === s.normalize('NFC') && !HIDDEN.test(s.replaceAll('\n', ''));

// Fixed messages only: validation errors never echo what was sent.
const STRICT = 'Remove unexpected fields.';
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'Expected a lowercase UUID.');
const version = z.number().int().min(0).max(MAX_VERSION);
const phrase = z.string().refine(isCanonicalPhrase, 'Use the canonical workflow question.');
const instructions = z.string().refine(isValidInstructions,
  `Use 1 to ${WORKFLOW_INSTRUCTIONS_MAX} characters of plain text without surrounding space or hidden characters.`);
export const workflowSelection = z.object({ expectedUserId: uuid, clientId: uuid.nullable(), phrase }).strict(STRICT);
const target = z.object({
  expectedUserId: uuid, clientId: uuid.nullable(), phrase, agencyVersion: version, clientVersion: version,
}).strict(STRICT).refine(t => t.clientId !== null || t.clientVersion === 0, {
  message: 'Agency edits use clientVersion 0.', path: ['clientVersion'],
});
const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('publish'), instructions }).strict(STRICT),
  z.object({ kind: z.literal('restore'), version }).strict(STRICT),
  z.object({ kind: z.literal('remove') }).strict(STRICT),
]);
export const workflowDraft = z.object({ target, change }).strict(STRICT);
export const workflowApproval = z.object({
  draft: workflowDraft,
  confirmation: z.string().regex(/^v1\.[0-9a-z]{1,12}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/, 'Preview again.'),
  confirm: z.literal(true),
}).strict(STRICT);

/** GET query: exactly expectedUserId and scope=agency|<client UUID>, once each. */
export function parseListQuery(params: URLSearchParams): { expectedUserId: string; clientId: string | null } {
  const keys = [...params.keys()];
  if (keys.length !== 2 || new Set(keys).size !== 2 || !keys.includes('expectedUserId') || !keys.includes('scope')) {
    throw bad('Use expectedUserId and scope only.');
  }
  const expectedUserId = uuid.safeParse(params.get('expectedUserId'));
  const scope = params.get('scope');
  const clientId = scope === 'agency' ? null : uuid.safeParse(scope);
  if (!expectedUserId.success || (clientId !== null && !clientId.success)) throw bad('Choose agency or an available client.');
  return { expectedUserId: expectedUserId.data, clientId: clientId?.data ?? null };
}

// The current role holder only: never a preview, an Admin or a member.
export function requireOwner(user: User, viewer: User | undefined, expectedUserId: string): void {
  if (viewer || !user.active || user.role !== 'owner' || !user.canKillSwitch) {
    throw forbidden('Only the Owner can manage chat workflows.');
  }
  if (expectedUserId !== user.id) throw forbidden('Your account changed. Reopen chat workflows.');
}

async function recheckOwner(q: Q, userId: string, clientId: string | null, lock: boolean): Promise<void> {
  const [u] = lock
    ? await q`select role, can_kill_switch, active from app.app_user where id=${userId} for share`
    : await q`select role, can_kill_switch, active from app.app_user where id=${userId}`;
  if (!u?.active || u.role !== 'owner' || !u.can_kill_switch) throw forbidden('Only the Owner can manage chat workflows.');
  if (!clientId) return;
  const [allowed] = lock
    ? await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId} for share of a`
    : await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId}`;
  if (!allowed) throw notFound('This client is unavailable.');
}
export const recheckWorkflowOwner = (q: Q, userId: string, clientId: string | null) => recheckOwner(q, userId, clientId, false);

const toHead = (row: Row | undefined): WorkflowHead =>
  row ? { version: Number(row.version), instructions: row.instructions ?? null } : { version: 0, instructions: null };

async function phraseRows(q: Q, clientId: string | null, key: string, limit: number): Promise<Row[]> {
  return q`select version, instructions, restored_version, created_at from app.chat_workflow_revision
    where client_id is not distinct from ${clientId}::uuid and phrase=${key} order by version desc limit ${limit}`;
}
const head = async (q: Q, clientId: string | null, key: string) => toHead((await phraseRows(q, clientId, key, 1))[0]);

async function scopeHeads(q: Q, clientId: string | null): Promise<Row[]> {
  return q`select distinct on (phrase) phrase, instructions is not null as active, created_at
    from app.chat_workflow_revision where client_id is not distinct from ${clientId}::uuid order by phrase, version desc`;
}
async function activeCount(q: Q, clientId: string | null): Promise<number> {
  return (await scopeHeads(q, clientId)).filter(r => r.active).length;
}

/** Every effective active phrase, inherited ones included, then up to 20 recent removals in the selected scope. */
export async function listWorkflows(q: Q, clientId: string | null): Promise<WorkflowList> {
  const agency = await scopeHeads(q, null);
  const own = clientId ? await scopeHeads(q, clientId) : agency;
  const source = new Map<string, 'agency' | 'client'>();
  for (const r of agency) if (r.active) source.set(r.phrase, 'agency');
  if (clientId) for (const r of own) if (r.active) source.set(r.phrase, 'client');
  const active = [...source].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([phrase, s]) => ({ phrase, source: s }));
  const removed = own.filter(r => !r.active && !source.has(r.phrase))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || (a.phrase < b.phrase ? -1 : 1))
    .slice(0, REMOVAL_LIMIT).map(r => ({ phrase: r.phrase as string, source: null }));
  return { items: [...active, ...removed] };
}

export async function workflowHistory(q: Q, userId: string, clientId: string | null, key: string): Promise<WorkflowHistory> {
  const rows = await phraseRows(q, clientId, key, WORKFLOW_HISTORY_LIMIT);
  const own = toHead(rows[0]);
  const agency = clientId ? await head(q, null, key) : own;
  return {
    target: { expectedUserId: userId, clientId, phrase: key, agencyVersion: agency.version, clientVersion: clientId ? own.version : 0 },
    effective: effectiveWorkflow(agency, clientId ? own : undefined),
    revisions: rows.map(row => ({
      version: Number(row.version), instructions: row.instructions ?? null, createdAt: isoReq(row.created_at),
      restoredVersion: row.restored_version == null ? null : Number(row.restored_version),
    })),
  };
}

// Bind agency previews to every client head for this phrase only, including
// resets, so an override added and removed still invalidates the review while
// unrelated workflows do not. No IDs leave the server.
async function overrideCoverage(q: Q, key: string): Promise<string> {
  const rows = await q`select client_id, max(version) as version from app.chat_workflow_revision
    where client_id is not null and phrase=${key} group by client_id order by client_id`;
  return createHash('sha256').update(rows.map(r => r.client_id + ':' + r.version).join(',')).digest('base64url');
}

interface Evaluated {
  before: EffectiveWorkflow | null;
  after: EffectiveWorkflow | null;
  next: { version: number; instructions: string | null; restoredVersion: number | null };
  material: unknown[];
}

// Recompute everything from the server's own state. A draft only names the
// versions it saw and the requested change; restores copy a server snapshot.
async function evaluate(q: Q, userId: string, draft: WorkflowDraft): Promise<Evaluated> {
  const { clientId, phrase: key, agencyVersion, clientVersion } = draft.target;
  const agency = await head(q, null, key);
  const client = clientId ? await head(q, clientId, key) : undefined;
  if (agencyVersion !== agency.version || clientVersion !== (client?.version ?? 0)) throw conflict(CHANGED);
  const scope = client ?? agency;
  let instructions: string | null = null, restoredVersion: number | null = null;
  const { change } = draft;
  if (change.kind === 'publish') {
    instructions = change.instructions;
  } else if (change.kind === 'restore') {
    if (change.version >= scope.version) throw bad('Choose an earlier version to restore.');
    if (change.version > 0) {
      const [row] = await q`select instructions from app.chat_workflow_revision
        where client_id is not distinct from ${clientId}::uuid and phrase=${key} and version=${change.version}`;
      if (!row) throw notFound('That version is unavailable.');
      instructions = row.instructions ?? null;
    }
    restoredVersion = change.version;
  } else if (scope.instructions === null) {
    throw bad(clientId ? 'This client already uses the agency workflow.' : 'There is no workflow to remove.');
  }
  if (instructions === scope.instructions) throw bad('That matches the current workflow.');
  if (instructions !== null && scope.instructions === null && await activeCount(q, clientId) >= WORKFLOW_SCOPE_LIMIT) {
    throw bad(`Each scope can have up to ${WORKFLOW_SCOPE_LIMIT} active workflows. Remove one first.`);
  }
  const next = { version: scope.version + 1, instructions, restoredVersion };
  const before = effectiveWorkflow(agency, client);
  const after = clientId ? effectiveWorkflow(agency, next) : effectiveWorkflow(next);
  const tuple = (e: EffectiveWorkflow | null) => e && [e.source, e.version, e.instructions];
  const requested = change.kind === 'publish' ? ['publish', change.instructions]
    : change.kind === 'restore' ? ['restore', change.version] : ['remove'];
  const material = [
    userId, clientId, key, agency.version, client?.version ?? 0, requested,
    next.version, instructions, restoredVersion, tuple(before), tuple(after),
    clientId ? null : await overrideCoverage(q, key),
  ];
  return { before, after, next, material };
}

function mac(secret: string, material: unknown[], issued: string, nonce: string): string {
  if (!secret) throw forbidden('Chat workflows are unavailable.');
  const key = createHmac('sha256', secret).update(DOMAIN).digest();
  return createHmac('sha256', key).update(JSON.stringify([...material, issued, nonce])).digest('base64url');
}

function confirmation(secret: string, material: unknown[], now: number): string {
  const issued = now.toString(36), nonce = randomBytes(16).toString('base64url');
  return `v1.${issued}.${nonce}.${mac(secret, material, issued, nonce)}`;
}

function verify(secret: string, token: string, material: unknown[], now: number): void {
  const [, issued = '', nonce = '', given = ''] = token.split('.');
  const at = parseInt(issued, 36);
  if (!Number.isSafeInteger(at) || now - at > CONFIRMATION_TTL_MS || at > now + 60_000) {
    throw conflict('This preview expired. Preview again before publishing.');
  }
  const expected = Buffer.from(mac(secret, material, issued, nonce));
  const actual = Buffer.from(given);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw conflict('This preview no longer matches. Preview again before publishing.');
  }
}

export async function previewWorkflow(q: Q, secret: string, userId: string, draft: WorkflowDraft, now = Date.now()): Promise<WorkflowPreview> {
  await recheckOwner(q, userId, draft.target.clientId, false);
  const { before, after, material } = await evaluate(q, userId, draft);
  return { draft, before, after, confirmation: confirmation(secret, material, now) };
}

export async function publishWorkflow(
  tx: Q, secret: string, userId: string, approval: z.infer<typeof workflowApproval>, now = Date.now(),
): Promise<WorkflowHistory> {
  const { draft } = approval;
  const { clientId, phrase: key } = draft.target;
  await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
  await recheckOwner(tx, userId, clientId, true);
  const { next, material } = await evaluate(tx, userId, draft);
  verify(secret, approval.confirmation, material, now);
  try {
    await tx`insert into app.chat_workflow_revision(client_id,phrase,version,instructions,restored_version,author_id)
      values (${clientId}::uuid,${key},${next.version},${next.instructions},${next.restoredVersion},${userId})`;
  } catch (e) {
    // Database messages and details may hold the row; never pass them on.
    const code = (e as { code?: string }).code;
    if (code === '23505' || code === '23514') throw conflict(CHANGED);
    throw new Error('Chat workflow insert failed.');
  }
  await audit(tx, {
    actorKind: 'user', actorUserId: userId, action: 'chat_workflow_update', targetType: 'chat_workflow',
    targetId: clientId ?? 'agency', clientId, outcome: 'allowed',
    details: { scope: clientId ? 'client' : 'agency', kind: draft.change.kind, version: next.version,
      restoredVersion: next.restoredVersion, active: next.instructions !== null },
  });
  return workflowHistory(tx, userId, clientId, key);
}
