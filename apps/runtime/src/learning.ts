// Learning from corrections (build plan 3.2, 3.6; W6).
//
// A run can only insert a pending app.learning_proposal (app_mcp.propose_learning,
// 52_learning.sql). This module is the only place a proposal becomes a
// revision. Approve, decline and undo are each one transaction:
//
// - approve locks the proposal, rechecks who may decide it (D4, against the
//   database), validates the payload again (prompt bodies are linted), and
//   writes the revision through the W4/W5 writers with source_proposal_id
//   (prompts, rules) or origin learning:<id> (knowledge). A head that moved
//   since the proposal (stale base_version) marks the proposal 'stale' and is
//   returned as a 409 StaleConflict;
// - decline marks it declined;
// - undo writes a new revision equal to the pre-approval version (or switches
//   a created entry or rule off) and marks it undone. If the head moved on
//   since the approval it returns a 409 with a diff for a manual restore.
//
// Who decides (decision D4, the same as the direct editors): the Owner for
// prompts, agency-wide knowledge and rules, and every calculation; the Owner or
// an Admin with access to the client for a client's knowledge and answer or
// workflow rules. The list shows each person only the proposals they may decide.
import {
  KNOWLEDGE_KINDS, RULE_KINDS,
  type AppliedRevision, type KnowledgeKind, type LearningProposal, type LearningStatus, type PromptLintIssue,
  type PromptLintRejection, type RuleKind, type RuleStatus, type StaleConflict, type User,
} from '@koup-agents/contracts';
import { audit } from './audit.ts';
import type { Q } from './db.ts';
import { knowledgeHead, StaleError, writeKnowledgeRevision } from './knowledge.ts';
import { lintPrompt } from './prompt/lint.ts';
import { isPromptTarget, PromptConflict, promptHead, promptVersion, writePromptRevision } from './prompt/revisions.ts';
import { RULE_INSTRUCTION_MAX, RULE_KEY_RE, ruleHead, writeRuleRevision } from './rules.ts';
import { requireScopeWriter } from './api/routes-knowledge.ts';
import { bad, HttpError, isoReq, isUuid, notFound, type Row } from './util.ts';

export const LEARNING_LIST_LIMIT = 200;
const STATUSES: readonly LearningStatus[] = ['pending', 'approved', 'declined', 'stale', 'undone'];
export const isLearningStatus = (s: unknown): s is LearningStatus => typeof s === 'string' && (STATUSES as readonly string[]).includes(s);

export function learningProposal(r: Row): LearningProposal {
  return {
    id: r.id, target: r.target, action: r.action, targetKey: r.target_key ?? null, clientId: r.client_id ?? null,
    baseVersion: r.base_version == null ? null : Number(r.base_version), payload: r.payload ?? {}, reason: r.reason,
    conversationId: r.conversation_id ?? null, sourceMessageId: r.source_message_id ?? null, proposedByAgentId: r.proposed_by_agent_id,
    proposedForUserId: r.proposed_for_user_id, status: r.status, decidedBy: r.decided_by ?? null,
    decidedAt: r.decided_at ? isoReq(r.decided_at) : null, declineNote: r.decline_note ?? null, applied: (r.applied ?? null) as AppliedRevision | null,
    undoneBy: r.undone_by ?? null, undoneAt: r.undone_at ? isoReq(r.undone_at) : null, createdAt: isoReq(r.created_at),
  };
}

/** A calculation rule: Owner-only in every scope. Keys of other kinds never start with calc. */
const isCalculation = (target: string, key: string | null, payload: Record<string, unknown>) =>
  target === 'rule' && (payload.kind === 'calculation' || (key ?? '').startsWith('calc.'));

/**
 * The proposals this person may decide, as one SQL condition on alias l
 * (shared by the list and the pending count, so the badge and the inbox agree).
 * The Owner: every proposal for the agency or a client they can access. An
 * Admin: client-scoped knowledge and answer or workflow rule proposals for
 * clients they can access. Everyone else: none.
 */
function decidable(q: Q, userId: string) {
  return q`(exists (select from app.app_user u where u.id=${userId}::uuid and u.active and u.role='owner' and u.can_kill_switch)
      and (l.client_id is null or exists (select from app.user_client_access a where a.user_id=${userId}::uuid and a.client_id=l.client_id)))
    or (exists (select from app.app_user u where u.id=${userId}::uuid and u.active and u.can_admin)
      and l.client_id is not null and l.target in ('knowledge','rule')
      and not (l.target='rule' and (l.payload->>'kind' = 'calculation' or coalesce(l.target_key,'') like 'calc.%'))
      and exists (select from app.user_client_access a where a.user_id=${userId}::uuid and a.client_id=l.client_id))`;
}

export async function listLearning(q: Q, userId: string, status: LearningStatus | null): Promise<LearningProposal[]> {
  const rows = await q`select l.* from app.learning_proposal l
    where (${decidable(q, userId)}) ${status ? q`and l.status=${status}` : q``}
    order by l.created_at desc, l.id limit ${LEARNING_LIST_LIMIT}`;
  return rows.map(learningProposal);
}

/** Pending proposals this person may decide (the settings badge and the live event). */
export async function pendingLearningCount(q: Q, userId: string): Promise<number> {
  const [r] = await q`select count(*)::int as n from app.learning_proposal l where l.status='pending' and (${decidable(q, userId)})`;
  return Number(r?.n ?? 0);
}

/* ---------------------------------------------------------------------------------------------- Payload validation */

type Payload = Record<string, unknown>;
const isObj = (v: unknown): v is Payload => typeof v === 'object' && v !== null && !Array.isArray(v);

function onlyKeys(p: Payload, keys: string[]): void {
  const extra = Object.keys(p).filter(k => !keys.includes(k));
  if (extra.length) throw bad(`The proposal has unknown fields: ${extra.join(', ')}.`);
}
function text(p: Payload, k: string, min: number, max: number, required = true): string | null {
  const v = p[k];
  if (v === undefined || v === null) { if (required) throw bad(`${k} is required.`); return null; }
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw bad(`${k} must be ${min} to ${max} characters.`);
  return v;
}
function names(p: Payload, k: string, max: number, re: RegExp): string[] | undefined {
  const v = p[k];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > max || v.some(x => typeof x !== 'string' || !re.test(x))) throw bad(`${k} must be a list of at most ${max} names.`);
  return v as string[];
}

/** Applies a body_patch to a prompt body (the same rules as propose_learning). */
export function applyBodyPatch(body: string, patch: unknown): string {
  if (!isObj(patch)) throw bad('body_patch must be { find, replace } or { append }.');
  if ('append' in patch) {
    onlyKeys(patch, ['append']);
    const add = text(patch, 'append', 1, 2000)!;
    return (body.trim() ? `${body.replace(/[ \t\r\n]+$/, '')}\n\n` : '') + add;
  }
  onlyKeys(patch, ['find', 'replace']);
  const find = text(patch, 'find', 1, 2000, false);
  if (find === null) return text(patch, 'replace', 1, 12000)!;
  const replace = patch.replace;
  if (typeof replace !== 'string' || replace.length > 4000) throw bad('replace must be at most 4000 characters.');
  const at = body.indexOf(find);
  if (at < 0) throw bad('The text this change replaces is no longer in the prompt.');
  if (body.indexOf(find, at + 1) >= 0) throw bad('The text this change replaces occurs more than once in the prompt.');
  return body.slice(0, at) + replace + body.slice(at + find.length);
}

interface KnowledgeFields { title: string; body: string; kind: KnowledgeKind; tags: string[] }
interface RuleFields { kind: RuleKind; title: string; appliesWhen: string; instruction: string | null; params: Payload | null; agents?: string[] }

function knowledgeFields(p: Payload): KnowledgeFields {
  onlyKeys(p, ['title', 'body', 'kind', 'tags']);
  const kind = text(p, 'kind', 1, 20)!;
  if (!(KNOWLEDGE_KINDS as readonly string[]).includes(kind)) throw bad('Choose a knowledge kind.');
  return { title: text(p, 'title', 3, 120)!, body: text(p, 'body', 1, 2000)!, kind: kind as KnowledgeKind,
    tags: names(p, 'tags', 8, /^[a-z0-9][a-z0-9_-]{0,31}$/) ?? [] };
}

function ruleFields(p: Payload): RuleFields {
  onlyKeys(p, ['kind', 'title', 'applies_when', 'instruction', 'params', 'agents']);
  const kind = text(p, 'kind', 1, 20)!;
  if (!(RULE_KINDS as readonly string[]).includes(kind)) throw bad('Choose a rule kind.');
  const agents = names(p, 'agents', 12, /^[a-z][a-z0-9_]{1,40}$/);
  if (agents && !agents.length) throw bad('Choose the agents this rule applies to.');
  const out: RuleFields = { kind: kind as RuleKind, title: text(p, 'title', 3, 120)!.trim(), appliesWhen: text(p, 'applies_when', 3, 400)!,
    instruction: null, params: null, ...(agents ? { agents } : {}) };
  if (kind === 'calculation') {
    if (p.instruction !== undefined) throw bad('A calculation has params, not an instruction.');
    if (!isObj(p.params)) throw bad('Choose a supported calculation.');
    out.params = p.params;
  } else {
    if (p.params !== undefined) throw bad('Only a calculation has params.');
    out.instruction = text(p, 'instruction', 1, RULE_INSTRUCTION_MAX)!;
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- Decisions */

/** 400 with every blocking prompt lint issue (contract PromptLintRejection). Nothing is written. */
export class LearningLintError extends HttpError {
  constructor(readonly lint: PromptLintIssue[]) {
    super('invalid', `This change cannot be saved: ${lint.map(i => i.message).join(' ')}`);
  }
  body(): PromptLintRejection { return { error: { code: 'invalid', message: this.message }, lint: this.lint }; }
}

export type DecisionResult = { proposal: LearningProposal } | { stale: StaleConflict };

async function lockProposal(tx: Q, id: string): Promise<Row> {
  if (!isUuid(id)) throw notFound('No such proposal.');
  const [row] = await tx`select * from app.learning_proposal where id=${id} for update`;
  if (!row) throw notFound('No such proposal.');
  return row;
}

/** D4, rechecked in the decision transaction. 403 for the wrong role, 404 for a client the person cannot access. */
async function requireDecider(tx: Q, user: User, row: Row, payload: Payload): Promise<void> {
  const ownerOnly = row.target === 'prompt' || row.client_id === null || isCalculation(row.target, row.target_key, payload)
    || isCalculation(row.target, row.target_key, row.payload ?? {});
  await requireScopeWriter(tx, user, row.client_id ?? null, ownerOnly);
  if (row.target === 'rule' && row.action === 'retire' && !ownerOnly && row.target_key) {
    // A retire has no payload: the kind comes from the rule it switches off.
    const head = await ruleHead(tx, row.target_key, row.client_id) ?? await ruleHead(tx, row.target_key, null);
    if (head?.kind === 'calculation') await requireScopeWriter(tx, user, row.client_id, true);
  }
}

const staleBody = (e: StaleError | PromptConflict): StaleConflict =>
  e instanceof StaleError ? e.body() : { error: { code: 'conflict', message: e.message }, currentVersion: e.currentVersion };

/** Runs a write in a savepoint so a stale head can mark the proposal 'stale' and still commit. */
async function guarded<T>(tx: Q, write: (sp: Q) => Promise<T>): Promise<T | { stale: StaleConflict }> {
  try {
    return await (tx as unknown as { savepoint: <R>(fn: (sp: Q) => Promise<R>) => Promise<R> }).savepoint(write);
  } catch (e) {
    if (e instanceof StaleError || e instanceof PromptConflict) return { stale: staleBody(e) };
    throw e;
  }
}

type Change =
  | { status: 'stale' }
  | { status: 'declined'; by: string; note: string | null }
  | { status: 'approved'; by: string; applied: AppliedRevision; payload: Payload }
  | { status: 'undone'; by: string };

async function finish(tx: Q, id: string, c: Change): Promise<LearningProposal> {
  const [row] = c.status === 'stale' ? await tx`update app.learning_proposal set status='stale' where id=${id} returning *`
    : c.status === 'declined' ? await tx`update app.learning_proposal set status='declined', decided_by=${c.by}, decided_at=now(), decline_note=${c.note}
        where id=${id} returning *`
    : c.status === 'approved' ? await tx`update app.learning_proposal set status='approved', decided_by=${c.by}, decided_at=now(),
        applied=${JSON.stringify(c.applied)}::text::jsonb, payload=${JSON.stringify(c.payload)}::text::jsonb where id=${id} returning *`
    : await tx`update app.learning_proposal set status='undone', undone_by=${c.by}, undone_at=now() where id=${id} returning *`;
  return learningProposal(row!);
}

/**
 * Approve: one transaction. Returns { stale } (and commits status 'stale') when the
 * head moved since the proposal. Throws LearningLintError for a blocked prompt.
 */
export async function approveLearning(tx: Q, user: User, id: string, edited?: Payload): Promise<DecisionResult> {
  const row = await lockProposal(tx, id);
  const payload: Payload = edited ?? row.payload ?? {};
  if (edited !== undefined && row.action === 'retire' && Object.keys(edited).length) throw bad('A retire proposal has nothing to edit.');
  await requireDecider(tx, user, row, payload);
  if (row.status !== 'pending') throw bad(`This proposal is already ${row.status}.`);
  const base = row.base_version == null ? null : Number(row.base_version);
  const clientId: string | null = row.client_id ?? null;
  const key: string | null = row.target_key ?? null;
  const markStale = async (stale: StaleConflict): Promise<DecisionResult> => {
    await finish(tx, id, { status: 'stale' });
    await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'learning_approve', targetType: 'learning_proposal', targetId: id,
      clientId, outcome: 'denied', details: { reason: 'stale', currentVersion: stale.currentVersion, baseVersion: base } });
    return { stale };
  };

  let applied: AppliedRevision;
  let stored: Payload = payload;
  if (row.target === 'prompt') {
    if (row.action !== 'update' || clientId !== null || !key || !isPromptTarget(key)) throw bad('A prompt proposal can only update one prompt.');
    // body is the full text propose_learning computed; it is recomputed here from body_patch, never trusted.
    onlyKeys(payload, ['target', 'body_patch', 'body']);
    if ((payload.target ?? key) !== key) throw bad('The proposal names another prompt.');
    // The patch applies to the version it was written against. A moved head is stale before anything else.
    const head = await promptHead(tx, key);
    if ((head?.version ?? null) !== base) {
      return markStale({ error: { code: 'conflict', message: 'This prompt changed since the agent proposed it.' }, currentVersion: head?.version ?? null });
    }
    const body = applyBodyPatch(head?.body ?? '', payload.body_patch);
    const lint = lintPrompt(body);
    if (lint.length) throw new LearningLintError(lint);
    const out = await guarded(tx, sp => writePromptRevision(sp, {
      target: key, body, baseVersion: base, authorId: user.id, sourceProposalId: id,
      note: `Learning: ${String(row.reason)}`.slice(0, 500),
    }));
    if ('stale' in out) return markStale(out.stale);
    applied = { table: 'prompt_revision', key, client_id: null, version: out.version };
    stored = { target: key, body_patch: payload.body_patch, body };
  } else if (row.target === 'knowledge') {
    let out;
    if (row.action === 'retire') {
      const head = key ? await knowledgeHead(tx, key) : undefined;
      if (!head) throw notFound('No such knowledge entry.');
      if (head.status === 'retired') throw bad('This entry is already retired.');
      out = await guarded(tx, sp => writeKnowledgeRevision(sp, {
        entryId: key!, baseVersion: base, clientId, title: head.title, body: head.body, kind: head.kind, tags: head.tags ?? [],
        status: 'retired', origin: `learning:${id}`, authorId: user.id,
      }));
      stored = {};
    } else {
      const f = knowledgeFields(payload);
      out = await guarded(tx, sp => writeKnowledgeRevision(sp, {
        ...(row.action === 'update' ? { entryId: key!, baseVersion: base } : {}), clientId, ...f,
        origin: `learning:${id}`, authorId: user.id,
      }));
    }
    if ('stale' in out) return markStale(out.stale);
    applied = { table: 'knowledge_revision', key: out.entryId, client_id: clientId, version: out.version };
  } else if (row.target === 'rule') {
    if (!key || !RULE_KEY_RE.test(key)) throw bad('This rule proposal has no valid key.');
    let fields: RuleFields & { status?: RuleStatus };
    if (row.action === 'retire') {
      const head = await ruleHead(tx, key, clientId);
      const source = head ?? (clientId ? await ruleHead(tx, key, null) : undefined);
      if (!source) throw notFound('No such rule.');
      if (head?.status === 'retired') throw bad('This rule is already off.');
      fields = { kind: source.kind, title: source.title, appliesWhen: source.applies_when, instruction: source.instruction ?? null,
        params: source.params ?? null, agents: [...(source.agents ?? [])], status: 'retired' };
      stored = {};
    } else {
      fields = ruleFields(payload);
      if (row.action === 'create' && fields.kind !== 'calculation' && key.startsWith('calc.')) throw bad('The calc. prefix is reserved for named calculations.');
      // An edit cannot turn an answer rule into a calculation behind an Admin's back: requireDecider saw both payloads.
      stored = payload;
    }
    const out = await guarded(tx, sp => writeRuleRevision(sp, {
      ruleKey: key, clientId, baseVersion: base, kind: fields.kind, title: fields.title, appliesWhen: fields.appliesWhen,
      instruction: fields.instruction, params: fields.params, ...(fields.agents ? { agents: fields.agents } : {}),
      ...(fields.status ? { status: fields.status } : {}), authorId: user.id, sourceProposalId: id,
    }));
    if ('stale' in out) return markStale(out.stale);
    applied = { table: 'business_rule_revision', key, client_id: clientId, version: out.version };
  } else {
    throw bad('Unknown proposal target.');
  }

  const proposal = await finish(tx, id, { status: 'approved', by: user.id, applied, payload: stored });
  await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'learning_approve', targetType: 'learning_proposal', targetId: id,
    clientId, outcome: 'allowed', details: { target: row.target, action: row.action, key: applied.key, version: applied.version, edited: edited !== undefined } });
  return { proposal };
}

/** Decline a pending or stale proposal. Nothing else changes. */
export async function declineLearning(tx: Q, user: User, id: string, note?: string): Promise<LearningProposal> {
  const row = await lockProposal(tx, id);
  await requireDecider(tx, user, row, row.payload ?? {});
  if (row.status !== 'pending' && row.status !== 'stale') throw bad(`This proposal is already ${row.status}.`);
  const proposal = await finish(tx, id, { status: 'declined', by: user.id, note: note?.trim() || null });
  await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'learning_decline', targetType: 'learning_proposal', targetId: id,
    clientId: row.client_id ?? null, outcome: 'allowed', details: { target: row.target, action: row.action, ...(note ? { note } : {}) } });
  return proposal;
}

/** A short line diff for a manual restore: '-' lines are in the approved version, '+' lines in the current head. */
export function textDiff(before: string, after: string): string {
  const a = before.split('\n'), b = after.split('\n');
  const inB = new Set(b), inA = new Set(a);
  return [...a.filter(l => !inB.has(l)).map(l => `- ${l}`), ...b.filter(l => !inA.has(l)).map(l => `+ ${l}`)].join('\n').slice(0, 8000);
}
const knowledgeText = (r: Row) => [r.title, '', r.body, '', `status: ${r.status}`].join('\n');
const ruleText = (r: Row) => [r.title, `applies when: ${r.applies_when}`, r.instruction ?? JSON.stringify(r.params ?? {}), `status: ${r.status}`].join('\n');

/**
 * Undo an approved proposal: a new revision equal to the version before it (a
 * created entry is retired; a created client override goes back to the agency
 * rule, or is switched off when there is none). 409 with a diff when the head
 * moved on since the approval.
 */
export async function undoLearning(tx: Q, user: User, id: string): Promise<DecisionResult> {
  const row = await lockProposal(tx, id);
  await requireDecider(tx, user, row, row.payload ?? {});
  const applied = row.applied as AppliedRevision | null;
  if (row.status !== 'approved' || !applied) throw bad(`Only an approved proposal can be undone; this one is ${row.status}.`);
  const v = Number(applied.version);
  const clientId = applied.client_id ?? null;
  const moved = (current: number | null, diff: string): DecisionResult => ({
    stale: { error: { code: 'conflict', message: 'This was changed again after the approval. Restore the earlier version by hand.' },
      currentVersion: current, ...(diff ? { diff } : {}) },
  });

  let version: number;
  if (applied.table === 'prompt_revision') {
    const head = await promptHead(tx, applied.key);
    const mine = await promptVersion(tx, applied.key, v);
    if (!head || !mine) throw notFound('No such prompt.');
    if (head.version !== v) return moved(head.version, textDiff(mine.body, head.body));
    const prev = await promptVersion(tx, applied.key, v - 1);
    if (!prev) throw bad('There is no earlier version of this prompt to go back to.');
    const lint = lintPrompt(prev.body);
    if (lint.length) throw new LearningLintError(lint);
    version = (await writePromptRevision(tx, {
      target: applied.key, body: prev.body, baseVersion: v, authorId: user.id, restoredVersion: prev.version,
      note: `Undo of learning proposal ${id}`,
    })).version;
  } else if (applied.table === 'knowledge_revision') {
    const head = await knowledgeHead(tx, applied.key);
    const [mine] = await tx`select * from app.knowledge_revision where entry_id=${applied.key} and version=${v}`;
    if (!head || !mine) throw notFound('No such knowledge entry.');
    if (Number(head.version) !== v) return moved(Number(head.version), textDiff(knowledgeText(mine), knowledgeText(head)));
    const [prev] = v > 1 ? await tx`select * from app.knowledge_revision where entry_id=${applied.key} and version=${v - 1}` : [];
    const from = prev ?? mine;
    version = (await writeKnowledgeRevision(tx, {
      entryId: applied.key, baseVersion: v, clientId, title: from.title, body: from.body, kind: from.kind, tags: [...(from.tags ?? [])],
      status: prev ? prev.status : 'retired', origin: 'owner', authorId: user.id, restoredVersion: prev ? Number(prev.version) : null,
    })).version;
  } else if (applied.table === 'business_rule_revision') {
    const head = await ruleHead(tx, applied.key, clientId);
    const [mine] = await tx`select * from app.business_rule_revision where rule_key=${applied.key}
      and client_id is not distinct from ${clientId}::uuid and version=${v}`;
    if (!head || !mine) throw notFound('No such rule.');
    if (Number(head.version) !== v) return moved(Number(head.version), textDiff(ruleText(mine), ruleText(head)));
    const [prev] = v > 1 ? await tx`select * from app.business_rule_revision where rule_key=${applied.key}
      and client_id is not distinct from ${clientId}::uuid and version=${v - 1}` : [];
    const from = prev ?? mine;
    const status: RuleStatus = prev ? prev.status
      : clientId && await ruleHead(tx, applied.key, null) ? 'inherited' : 'retired';
    version = (await writeRuleRevision(tx, {
      ruleKey: applied.key, clientId, baseVersion: v, kind: from.kind, title: from.title, appliesWhen: from.applies_when,
      instruction: from.instruction ?? null, params: from.params ?? null, agents: [...(from.agents ?? [])], status,
      authorId: user.id, restoredVersion: prev ? Number(prev.version) : null,
    })).version;
  } else {
    throw bad('Unknown revision table.');
  }

  const proposal = await finish(tx, id, { status: 'undone', by: user.id });
  await audit(tx, { actorKind: 'user', actorUserId: user.id, action: 'learning_undo', targetType: 'learning_proposal', targetId: id,
    clientId, outcome: 'allowed', details: { table: applied.table, key: applied.key, undid: v, version } });
  return { proposal };
}

