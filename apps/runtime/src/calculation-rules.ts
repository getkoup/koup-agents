// Management of named calculation rules: Owner-only listing, history, signed
// preview and explicit publication per scope, plus team suggestions that the
// Owner accepts through the same signed preview or declines by exact id.
// A rule only selects one fixed calculation; nothing here reads source data,
// runs a model or evaluates anything but the fixed synthetic example. Names and
// rules never reach URLs, audit details, logs or error messages.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  CALCULATION_HISTORY_LIMIT, CALCULATION_PENDING_LIMIT, CALCULATION_SCOPE_LIMIT,
  calculationComparison, calculationName, effectiveCalculation, parseCalculationRule,
  type CalculationDraft, type CalculationHead, type CalculationHistory, type CalculationList,
  type CalculationPreview, type CalculationRule, type EffectiveCalculation, type User,
} from '@koup-agents/contracts';
import { audit } from './audit.ts';
import type { Q } from './db.ts';
import { bad, conflict, forbidden, HttpError, isoReq, notFound, type Row } from './util.ts';

export const CONFIRMATION_TTL_MS = 10 * 60_000;
export const REMOVAL_LIMIT = 20;
const MAX_VERSION = 1_000_000;
const DOMAIN = 'koup-agents/calculation-rule-confirmation/v1';
// One lock for every calculation write (revisions, suggestions, decisions). The
// insert triggers take the same lock, so direct writes serialize too.
const LOCK = 'app.calculation_revision';
const CHANGED = 'Calculations changed. Reopen to review the latest version.';
const OWNER_ONLY = 'Only the Owner can manage calculations.';
const UNAVAILABLE_CLIENT = 'This client is unavailable.';
const UNAVAILABLE_PROPOSAL = 'That suggestion is unavailable.';

// Fixed messages only: validation errors never echo what was sent.
const STRICT = 'Remove unexpected fields.';
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'Expected a lowercase UUID.');
const version = z.number().int().min(0).max(MAX_VERSION);
const name = z.string().refine(s => calculationName(s) === s, 'Use the canonical calculation name.');
const rule = z.unknown()
  .refine(v => parseCalculationRule(v) !== null, 'Choose a supported calculation.')
  .transform(v => parseCalculationRule(v)!);

export const calculationSelection = z.object({ expectedUserId: uuid, clientId: uuid.nullable(), name }).strict(STRICT);
export const calculationSuggestion = z.object({ expectedUserId: uuid, clientId: uuid.nullable(), name, rule }).strict(STRICT);
export const calculationDecline = z.object({ expectedUserId: uuid, clientId: uuid.nullable(), name, proposalId: uuid }).strict(STRICT);
const target = z.object({
  expectedUserId: uuid, clientId: uuid.nullable(), name, agencyVersion: version, clientVersion: version,
}).strict(STRICT).refine(t => t.clientId !== null || t.clientVersion === 0, {
  message: 'Agency edits use clientVersion 0.', path: ['clientVersion'],
});
const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('publish'), rule }).strict(STRICT),
  z.object({ kind: z.literal('restore'), version }).strict(STRICT),
  z.object({ kind: z.literal('remove') }).strict(STRICT),
  z.object({ kind: z.literal('accept'), proposalId: uuid }).strict(STRICT),
]);
export const calculationDraft = z.object({ target, change }).strict(STRICT);
export const calculationApproval = z.object({
  draft: calculationDraft,
  confirmation: z.string().regex(/^v1\.[0-9a-z]{1,12}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/, 'Preview again.'),
  confirm: z.literal(true),
}).strict(STRICT);
export type CalculationApprovalInput = z.infer<typeof calculationApproval>;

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

/** A digest of the exact signed-in session, so a review cannot move to another session. */
export function sessionBinding(cookie: string | null): string {
  if (!cookie) throw forbidden('Please sign in again.');
  return createHash('sha256').update('koup-agents/calculation-session/v1:' + cookie).digest('base64url');
}

// The current role holder only: never a preview, an Admin or a member.
export function requireOwner(user: User, viewer: User | undefined, expectedUserId: string): void {
  if (viewer || !user.active || user.role !== 'owner' || !user.canKillSwitch) throw forbidden(OWNER_ONLY);
  if (expectedUserId !== user.id) throw forbidden('Your account changed. Reopen calculations.');
}

// Any active team member acting as themselves, never during a View as session.
export function requireMember(user: User, viewer: User | undefined, expectedUserId: string): void {
  if (viewer || !user.active || user.role === 'system') throw forbidden('Return to your account to suggest a calculation.');
  if (expectedUserId !== user.id) throw forbidden('Your account changed. Reopen calculations.');
}

async function recheckClient(q: Q, userId: string, clientId: string | null, lock: boolean): Promise<void> {
  if (!clientId) return;
  const [allowed] = lock
    ? await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId} for share of a`
    : await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId}`;
  if (!allowed) throw notFound(UNAVAILABLE_CLIENT);
}

async function recheckOwner(q: Q, userId: string, clientId: string | null, lock: boolean): Promise<void> {
  const [u] = lock
    ? await q`select role, can_kill_switch, active from app.app_user where id=${userId} for share`
    : await q`select role, can_kill_switch, active from app.app_user where id=${userId}`;
  if (!u?.active || u.role !== 'owner' || !u.can_kill_switch) throw forbidden(OWNER_ONLY);
  await recheckClient(q, userId, clientId, lock);
}
export const recheckCalculationOwner = (q: Q, userId: string, clientId: string | null) => recheckOwner(q, userId, clientId, false);

async function recheckMember(q: Q, userId: string, clientId: string | null): Promise<void> {
  const [u] = await q`select role, active from app.app_user where id=${userId} for share`;
  if (!u?.active || u.role === 'system') throw forbidden('Return to your account to suggest a calculation.');
  await recheckClient(q, userId, clientId, true);
}

// Stored rules are reparsed every time. A malformed non-null rule stays
// non-null so a client override never falls through to the agency rule.
const MALFORMED = Symbol('malformed');
type Stored = CalculationRule | null | typeof MALFORMED;
function stored(value: unknown): Stored {
  if (value == null) return null;
  let raw = value;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return MALFORMED; } }
  return parseCalculationRule(raw) ?? MALFORMED;
}
function strict(value: Stored): CalculationRule | null {
  if (value === MALFORMED) throw new HttpError('internal', 'This calculation is unavailable.');
  return value;
}
interface Head { version: number; rule: Stored }
// effectiveCalculation reparses and refuses the marker, so it fails closed.
const asHead = (h: Head): CalculationHead => ({ version: h.version, rule: h.rule as CalculationRule | null });
const key = (r: Stored) => r === MALFORMED ? '!' : JSON.stringify(r);

async function nameRows(q: Q, clientId: string | null, n: string, limit: number): Promise<Row[]> {
  return q`select r.version, r.rule, r.restored_version, r.created_at, u.display_name as author
    from app.calculation_revision r join app.app_user u on u.id=r.author_id
    where r.client_id is not distinct from ${clientId}::uuid and r.name=${n} order by r.version desc limit ${limit}`;
}
const toHead = (row: Row | undefined): Head =>
  row ? { version: Number(row.version), rule: stored(row.rule) } : { version: 0, rule: null };
const head = async (q: Q, clientId: string | null, n: string) => toHead((await nameRows(q, clientId, n, 1))[0]);

async function scopeHeads(q: Q, clientId: string | null): Promise<Row[]> {
  return q`select distinct on (name) name, rule is not null as active, created_at
    from app.calculation_revision where client_id is not distinct from ${clientId}::uuid order by name, version desc`;
}
async function activeCount(q: Q, clientId: string | null): Promise<number> {
  return (await scopeHeads(q, clientId)).filter(r => r.active).length;
}

function proposalOut(row: Row) {
  return { id: row.id as string, name: row.name as string, rule: strict(stored(row.rule))!,
    author: row.author as string, createdAt: isoReq(row.created_at) };
}

/** Every effective name (inherited ones included), recent removals, and this scope's pending suggestions. */
export async function listCalculations(q: Q, clientId: string | null): Promise<CalculationList> {
  const agency = await scopeHeads(q, null);
  const own = clientId ? await scopeHeads(q, clientId) : agency;
  const source = new Map<string, 'agency' | 'client'>();
  for (const r of agency) if (r.active) source.set(r.name, 'agency');
  if (clientId) for (const r of own) if (r.active) source.set(r.name, 'client');
  const active = [...source].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([n, s]) => ({ name: n, source: s }));
  const removed = own.filter(r => !r.active && !source.has(r.name))
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime() || (a.name < b.name ? -1 : 1))
    .slice(0, REMOVAL_LIMIT).map(r => ({ name: r.name as string, source: null }));
  const pending = await q`select p.id, p.name, p.rule, p.created_at, u.display_name as author
    from app.calculation_proposal p join app.app_user u on u.id=p.author_id
    where p.client_id is not distinct from ${clientId}::uuid
      and not exists (select 1 from app.calculation_decision d where d.proposal_id=p.id)
    order by p.created_at, p.id limit ${CALCULATION_PENDING_LIMIT}`;
  return { items: [...active, ...removed], pending: pending.filter(r => stored(r.rule) !== MALFORMED).map(proposalOut) };
}

export async function calculationHistory(q: Q, userId: string, clientId: string | null, n: string): Promise<CalculationHistory> {
  const rows = await nameRows(q, clientId, n, CALCULATION_HISTORY_LIMIT);
  const own = toHead(rows[0]);
  const agency = clientId ? await head(q, null, n) : own;
  return {
    target: { expectedUserId: userId, clientId, name: n, agencyVersion: agency.version, clientVersion: clientId ? own.version : 0 },
    effective: effectiveCalculation(asHead(agency), clientId ? asHead(own) : undefined),
    // A malformed stored rule is never shown, restored or presented as a reset.
    revisions: rows.filter(row => stored(row.rule) !== MALFORMED).map(row => ({
      version: Number(row.version), rule: strict(stored(row.rule)), createdAt: isoReq(row.created_at),
      author: row.author as string, restoredVersion: row.restored_version == null ? null : Number(row.restored_version),
    })),
  };
}

// Bind agency previews to every client head for this name only, including
// resets, so an override added and removed still invalidates the review while
// unrelated calculations do not. No IDs leave the server.
async function overrideCoverage(q: Q, n: string): Promise<string> {
  const rows = await q`select client_id, max(version) as version from app.calculation_revision
    where client_id is not null and name=${n} group by client_id order by client_id`;
  return createHash('sha256').update(rows.map(r => r.client_id + ':' + r.version).join(',')).digest('base64url');
}

async function sessionControls(q: Q): Promise<string> {
  const [o] = await q`select access_revision from app.owner_options where singleton`;
  return String(o?.access_revision ?? 'none');
}

interface Evaluated {
  draft: CalculationDraft;
  before: EffectiveCalculation | null;
  after: EffectiveCalculation | null;
  next: { version: number; rule: CalculationRule | null; restoredVersion: number | null };
  proposalId: string | null;
  material: unknown[];
}

// Recompute everything from the server's own state. A draft only names the
// versions it saw and the requested change; restores and suggestions are
// resolved from server snapshots.
async function evaluate(q: Q, userId: string, session: string, draft: CalculationDraft): Promise<Evaluated> {
  const { clientId, name: n, agencyVersion, clientVersion } = draft.target;
  const agency = await head(q, null, n);
  const client = clientId ? await head(q, clientId, n) : undefined;
  if (agencyVersion !== agency.version || clientVersion !== (client?.version ?? 0)) throw conflict(CHANGED);
  const scope = client ?? agency;
  let next: CalculationRule | null = null, restoredVersion: number | null = null, proposalId: string | null = null;
  const { change } = draft;
  let requested: unknown[];
  if (change.kind === 'publish') {
    next = parseCalculationRule(change.rule);
    if (!next) throw bad('Choose a supported calculation.');
    requested = ['publish', next];
  } else if (change.kind === 'restore') {
    if (change.version >= scope.version) throw bad('Choose an earlier version to restore.');
    if (change.version > 0) {
      const [row] = await q`select rule from app.calculation_revision
        where client_id is not distinct from ${clientId}::uuid and name=${n} and version=${change.version}`;
      if (!row) throw notFound('That version is unavailable.');
      next = strict(stored(row.rule));
    }
    restoredVersion = change.version;
    requested = ['restore', change.version];
  } else if (change.kind === 'remove') {
    if (scope.rule === null) throw bad(clientId ? 'This client already uses the agency calculation.' : 'There is no calculation to remove.');
    requested = ['remove'];
  } else {
    const [row] = await q`select p.id, p.client_id, p.name, p.rule, p.author_id,
        exists (select 1 from app.calculation_decision d where d.proposal_id=p.id) as decided
      from app.calculation_proposal p where p.id=${change.proposalId}`;
    if (!row || row.client_id !== clientId || row.name !== n) throw notFound(UNAVAILABLE_PROPOSAL);
    if (row.decided) throw conflict('That suggestion was already reviewed.');
    next = strict(stored(row.rule));
    if (!next) throw notFound(UNAVAILABLE_PROPOSAL);
    proposalId = row.id;
    requested = ['accept', row.id, row.author_id, next];
  }
  if (key(next) === key(scope.rule)) throw bad('That matches the current calculation.');
  if (next !== null && scope.rule === null && await activeCount(q, clientId) >= CALCULATION_SCOPE_LIMIT) {
    throw bad(`Each scope can have up to ${CALCULATION_SCOPE_LIMIT} calculations. Remove one first.`);
  }
  const nextHead = { version: scope.version + 1, rule: next };
  const before = effectiveCalculation(asHead(agency), client && asHead(client));
  const after = clientId ? effectiveCalculation(asHead(agency), nextHead) : effectiveCalculation(nextHead);
  const tuple = (e: EffectiveCalculation | null) => e && [e.source, e.version, e.rule];
  const material = [
    userId, session, await sessionControls(q), clientId, n, agency.version, client?.version ?? 0,
    key(agency.rule), client ? key(client.rule) : null, requested,
    nextHead.version, next, restoredVersion, tuple(before), tuple(after),
    clientId ? null : await overrideCoverage(q, n),
  ];
  // Echo the canonical change, never the client's own ordering.
  const canonical: CalculationDraft = change.kind === 'publish' ? { target: draft.target, change: { kind: 'publish', rule: next! } } : draft;
  return { draft: canonical, before, after, next: { ...nextHead, restoredVersion }, proposalId, material };
}

function mac(secret: string, material: unknown[], issued: string, nonce: string): string {
  if (!secret) throw forbidden('Calculations are unavailable.');
  const k = createHmac('sha256', secret).update(DOMAIN).digest();
  return createHmac('sha256', k).update(JSON.stringify([...material, issued, nonce])).digest('base64url');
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

export async function previewCalculation(
  q: Q, secret: string, userId: string, session: string, draft: CalculationDraft, now = Date.now(),
): Promise<CalculationPreview> {
  await recheckOwner(q, userId, draft.target.clientId, false);
  const e = await evaluate(q, userId, session, draft);
  return { draft: e.draft, ...calculationComparison(e.before, e.after), confirmation: confirmation(secret, e.material, now) };
}

function writeFailed(e: unknown): never {
  // Database messages and details may hold the row; never pass them on.
  const code = (e as { code?: string }).code;
  if (code === '23505' || code === '23514') throw conflict(CHANGED);
  throw new Error('Calculation write failed.');
}

export async function publishCalculation(
  tx: Q, secret: string, userId: string, session: string, approval: CalculationApprovalInput, now = Date.now(),
): Promise<CalculationHistory> {
  const { draft } = approval;
  const { clientId, name: n } = draft.target;
  await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
  await recheckOwner(tx, userId, clientId, true);
  const { next, proposalId, material } = await evaluate(tx, userId, session, draft);
  verify(secret, approval.confirmation, material, now);
  try {
    await tx`insert into app.calculation_revision(client_id,name,version,rule,restored_version,author_id)
      values (${clientId}::uuid,${n},${next.version},${next.rule ? tx.json({ ...next.rule } as never) : null},${next.restoredVersion},${userId})`;
    if (proposalId) {
      await tx`insert into app.calculation_decision(proposal_id,decision,version,decided_by)
        values (${proposalId},'accepted',${next.version},${userId})`;
    }
  } catch (e) { writeFailed(e); }
  await audit(tx, {
    actorKind: 'user', actorUserId: userId, action: 'calculation_rule_update', targetType: 'calculation_rule',
    targetId: clientId ?? 'agency', clientId, outcome: 'allowed',
    details: { scope: clientId ? 'client' : 'agency', kind: draft.change.kind, version: next.version,
      restoredVersion: next.restoredVersion, active: next.rule !== null },
  });
  return calculationHistory(tx, userId, clientId, n);
}

/** A typed suggestion for review. Never published, and never reveals history or others' suggestions. */
export async function proposeCalculation(
  tx: Q, userId: string, s: z.infer<typeof calculationSuggestion>,
): Promise<{ id: string }> {
  await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
  await recheckMember(tx, userId, s.clientId);
  const canonical = parseCalculationRule(s.rule);
  if (!canonical) throw bad('Choose a supported calculation.');
  const body = tx.json({ ...canonical } as never);
  // A replay of the same author's identical pending suggestion returns it unchanged.
  const [same] = await tx`select p.id from app.calculation_proposal p
    where p.author_id=${userId} and p.client_id is not distinct from ${s.clientId}::uuid and p.name=${s.name}
      and p.rule=${body}::jsonb and not exists (select 1 from app.calculation_decision d where d.proposal_id=p.id)`;
  if (same) return { id: same.id };
  const [pending] = await tx`select count(*)::int as n from app.calculation_proposal p
    where p.client_id is not distinct from ${s.clientId}::uuid
      and not exists (select 1 from app.calculation_decision d where d.proposal_id=p.id)`;
  if (Number(pending?.n) >= CALCULATION_PENDING_LIMIT) throw conflict('Too many suggestions are waiting for review. Try again later.');
  let row: Row | undefined;
  try {
    [row] = await tx`insert into app.calculation_proposal(client_id,name,rule,author_id)
      values (${s.clientId}::uuid,${s.name},${body},${userId}) returning id`;
  } catch (e) { writeFailed(e); }
  await audit(tx, {
    actorKind: 'user', actorUserId: userId, action: 'calculation_rule_propose', targetType: 'calculation_proposal',
    targetId: row!.id, clientId: s.clientId, outcome: 'allowed', details: { scope: s.clientId ? 'client' : 'agency' },
  });
  return { id: row!.id };
}

/** The Owner declines one exact pending suggestion in the selected scope and name. */
export async function declineCalculation(
  tx: Q, userId: string, d: z.infer<typeof calculationDecline>,
): Promise<{ declined: true }> {
  await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
  await recheckOwner(tx, userId, d.clientId, true);
  const [row] = await tx`select p.client_id, p.name,
      exists (select 1 from app.calculation_decision x where x.proposal_id=p.id) as decided
    from app.calculation_proposal p where p.id=${d.proposalId}`;
  if (!row || row.client_id !== d.clientId || row.name !== d.name) throw notFound(UNAVAILABLE_PROPOSAL);
  if (row.decided) throw conflict('That suggestion was already reviewed.');
  try {
    await tx`insert into app.calculation_decision(proposal_id,decision,decided_by) values (${d.proposalId},'declined',${userId})`;
  } catch (e) { writeFailed(e); }
  await audit(tx, {
    actorKind: 'user', actorUserId: userId, action: 'calculation_rule_decline', targetType: 'calculation_proposal',
    targetId: d.proposalId, clientId: d.clientId, outcome: 'allowed', details: { scope: d.clientId ? 'client' : 'agency' },
  });
  return { declined: true };
}
