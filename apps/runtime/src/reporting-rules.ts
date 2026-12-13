// Owner management of versioned reporting defaults: read history, preview a
// change against a fixed synthetic example, and publish it with an explicit,
// server-signed approval. Nothing here reads source data or runs a model, and
// only the three published choices are ever stored.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import {
  REPORTING_ORDERS, effectiveReportingRule,
  type EffectiveReportingRule, type ReportingRule, type ReportingRuleDraft, type ReportingRuleHead,
  type ReportingRuleHistory, type ReportingRulePreview, type User,
} from '@koup-agents/contracts';
import { audit } from './audit.ts';
import type { Q } from './db.ts';
import { bad, conflict, forbidden, isoReq, notFound, type Row } from './util.ts';

export const HISTORY_LIMIT = 20;
export const CONFIRMATION_TTL_MS = 15 * 60_000;
const MAX_VERSION = 1_000_000;
const DOMAIN = 'koup-agents/reporting-rule-confirmation/v1';
// One lock for every reporting rule write, so first writes and agency/client
// pairs serialize and each recheck sees the other's commit.
const LOCK = 'app.reporting_rule_revision';

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, 'Expected a lowercase UUID.');
const version = z.number().int().min(0).max(MAX_VERSION);
export const reportingRuleSchema = z.object({
  order: z.enum(REPORTING_ORDERS), includeCollections: z.boolean(), separateDm: z.boolean(),
}).strict().refine(r => r.order !== 'collections_first' || r.includeCollections, {
  message: 'Enable Square collections to show them first.', path: ['includeCollections'],
});
const target = z.object({
  expectedUserId: uuid, clientId: uuid.nullable(), agencyVersion: version, clientVersion: version,
}).strict().refine(t => t.clientId !== null || t.clientVersion === 0, {
  message: 'Agency edits use clientVersion 0.', path: ['clientVersion'],
});
const change = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('publish'), rule: reportingRuleSchema }).strict(),
  z.object({ kind: z.literal('restore'), version }).strict(),
]);
export const reportingRuleDraft = z.object({ target, change }).strict();
export const reportingRuleApproval = z.object({
  draft: reportingRuleDraft,
  confirmation: z.string().regex(/^v1\.[0-9a-z]{1,12}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/, 'Preview again.'),
  confirm: z.literal(true),
}).strict();

/** GET query: exactly expectedUserId and scope=agency|<client UUID>, once each. */
export function parseHistoryQuery(params: URLSearchParams): { expectedUserId: string; clientId: string | null } {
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
    throw forbidden('Only the Owner can manage reporting defaults.');
  }
  if (expectedUserId !== user.id) throw forbidden('Your account changed. Reopen reporting defaults.');
}

async function recheckOwner(q: Q, userId: string, clientId: string | null, lock: boolean): Promise<void> {
  const [u] = lock
    ? await q`select role, can_kill_switch, active from app.app_user where id=${userId} for share`
    : await q`select role, can_kill_switch, active from app.app_user where id=${userId}`;
  if (!u?.active || u.role !== 'owner' || !u.can_kill_switch) throw forbidden('Only the Owner can manage reporting defaults.');
  if (!clientId) return;
  const [allowed] = lock
    ? await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId} for share of a`
    : await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${userId} and a.client_id=${clientId}`;
  if (!allowed) throw notFound('This client is unavailable.');
}

export const recheckReportingOwner = (q: Q, userId: string, clientId: string | null) => recheckOwner(q, userId, clientId, false);

function toRule(value: unknown): ReportingRule | null {
  if (value == null) return null;
  const raw = typeof value === 'string' ? JSON.parse(value) : value;
  return canonical(reportingRuleSchema.parse(raw));
}
const canonical = (r: ReportingRule): ReportingRule =>
  ({ order: r.order, includeCollections: r.includeCollections, separateDm: r.separateDm });
const sameRule = (a: ReportingRule | null, b: ReportingRule | null) =>
  JSON.stringify(a && canonical(a)) === JSON.stringify(b && canonical(b));

async function scopeRows(q: Q, clientId: string | null, limit: number): Promise<Row[]> {
  return q`select version, rule, restored_version, created_at from app.reporting_rule_revision
    where client_id is not distinct from ${clientId}::uuid order by version desc limit ${limit}`;
}
async function head(q: Q, clientId: string | null): Promise<ReportingRuleHead> {
  const [row] = await scopeRows(q, clientId, 1);
  return row ? { version: Number(row.version), rule: toRule(row.rule) } : { version: 0, rule: null };
}

// Bind agency previews to the client heads, including resets. An override
// added and then removed still invalidates the earlier review. No IDs leave the server.
async function overrideCoverage(q: Q): Promise<string> {
  const rows = await q`select client_id, max(version) as version from app.reporting_rule_revision
    where client_id is not null group by client_id order by client_id`;
  return createHash('sha256').update(rows.map(r => r.client_id + ':' + r.version).join(',')).digest('base64url');
}

export async function reportingRuleHistory(q: Q, userId: string, clientId: string | null): Promise<ReportingRuleHistory> {
  const rows = await scopeRows(q, clientId, HISTORY_LIMIT);
  const own = rows[0] ? { version: Number(rows[0].version), rule: toRule(rows[0].rule) } : { version: 0, rule: null };
  const agency = clientId ? await head(q, null) : own;
  return {
    target: { expectedUserId: userId, clientId, agencyVersion: agency.version, clientVersion: clientId ? own.version : 0 },
    effective: effectiveReportingRule(agency, clientId ? own : undefined),
    revisions: rows.map(row => ({
      version: Number(row.version), rule: toRule(row.rule), createdAt: isoReq(row.created_at),
      restoredVersion: row.restored_version == null ? null : Number(row.restored_version),
    })),
  };
}

interface Evaluated {
  before: EffectiveReportingRule;
  after: EffectiveReportingRule;
  next: { version: number; rule: ReportingRule | null; restoredVersion: number | null };
  material: unknown[];
}

// Recompute everything from the server's own state. A draft only names the
// versions it saw and the requested change.
async function evaluate(q: Q, userId: string, draft: ReportingRuleDraft): Promise<Evaluated> {
  const { clientId, agencyVersion, clientVersion } = draft.target;
  const agency = await head(q, null);
  const client = clientId ? await head(q, clientId) : undefined;
  if (agencyVersion !== agency.version || clientVersion !== (client?.version ?? 0)) {
    throw conflict('Reporting defaults changed. Reopen to review the latest version.');
  }
  const scope = client ?? agency;
  let rule: ReportingRule | null, restoredVersion: number | null = null;
  if (draft.change.kind === 'publish') {
    rule = canonical(draft.change.rule);
  } else {
    const from = draft.change.version;
    if (from >= scope.version) throw bad('Choose an earlier version to restore.');
    if (from === 0) rule = null;
    else {
      const [row] = await q`select rule from app.reporting_rule_revision
        where client_id is not distinct from ${clientId}::uuid and version=${from}`;
      if (!row) throw notFound('That version is unavailable.');
      rule = toRule(row.rule);
    }
    restoredVersion = from;
  }
  if (sameRule(rule, scope.rule)) throw bad('That matches the current choice.');
  const next = { version: scope.version + 1, rule, restoredVersion };
  const before = effectiveReportingRule(agency, client);
  const after = clientId ? effectiveReportingRule(agency, next) : effectiveReportingRule(next);
  const tuple = (e: EffectiveReportingRule) => [e.source, e.version, e.rule.order, e.rule.includeCollections, e.rule.separateDm];
  const material = [
    userId, clientId, agency.version, client?.version ?? 0,
    draft.change.kind === 'publish' ? ['publish', canonical(draft.change.rule)] : ['restore', draft.change.version],
    next.version, rule, restoredVersion, tuple(before), tuple(after),
    clientId ? null : await overrideCoverage(q),
  ];
  return { before, after, next, material };
}

function mac(secret: string, material: unknown[], issued: string, nonce: string): string {
  if (!secret) throw forbidden('Reporting defaults are unavailable.');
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

const SAMPLE = 'Synthetic example for a weekly booking report';
/** The same fixed facts, arranged by a rule. No source is queried. */
export function syntheticLines(rule: ReportingRule): string[] {
  const counts = ['8 non-cancelled bookings created this week (UTC).'];
  if (rule.separateDm) counts.push('DM bookings account for 3 of the 8.');
  const booking = 'Expected booking value is USD 600, a partial total from 6 bookings including one priced at USD 0. The 2 unpriced bookings are excluded from value.';
  const collections = rule.includeCollections
    ? ['Square collections were USD 400 net after refunds, separate from booking value.'] : [];
  const lines = rule.order === 'booking_value_first' ? [booking, ...collections, ...counts]
    : rule.order === 'collections_first' ? [...collections, booking, ...counts]
    : [...counts, booking, ...collections];
  if (rule.includeCollections) lines.push('Without permitted Square data, keep the booking figures and say “Square collections unavailable”.');
  return [SAMPLE, ...lines];
}

export async function previewReportingRule(q: Q, secret: string, userId: string, draft: ReportingRuleDraft, now = Date.now()): Promise<ReportingRulePreview> {
  await recheckOwner(q, userId, draft.target.clientId, false);
  const { before, after, material } = await evaluate(q, userId, draft);
  return {
    draft, synthetic: true,
    before: { effective: before, lines: syntheticLines(before.rule) },
    after: { effective: after, lines: syntheticLines(after.rule) },
    confirmation: confirmation(secret, material, now),
  };
}

export async function publishReportingRule(
  tx: Q, secret: string, userId: string, approval: z.infer<typeof reportingRuleApproval>, now = Date.now(),
): Promise<ReportingRuleHistory> {
  const { draft } = approval;
  const clientId = draft.target.clientId;
  await tx`select pg_advisory_xact_lock(hashtext(${LOCK}))`;
  await recheckOwner(tx, userId, clientId, true);
  const { next, material } = await evaluate(tx, userId, draft);
  verify(secret, approval.confirmation, material, now);
  try {
    await tx`insert into app.reporting_rule_revision(client_id,version,rule,restored_version,author_id)
      values (${clientId}::uuid,${next.version},${next.rule ? tx.json({ ...next.rule }) : null},${next.restoredVersion},${userId})`;
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('Reporting defaults changed. Reopen to review the latest version.');
    throw e;
  }
  await audit(tx, {
    actorKind: 'user', actorUserId: userId, action: 'reporting_rule_update', targetType: 'reporting_rule',
    targetId: clientId ?? 'agency', clientId, outcome: 'allowed',
    details: { scope: clientId ? 'client' : 'agency', kind: draft.change.kind, version: next.version,
      restoredVersion: next.restoredVersion, rule: next.rule },
  });
  return reportingRuleHistory(tx, userId, clientId);
}
