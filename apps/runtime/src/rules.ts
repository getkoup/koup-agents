// Business rules (build plan 3.1, 3.6; W5). One store for answer rules,
// workflows and named calculations, agency-wide with client overrides; they
// replace the reporting defaults, chat workflows and calculation rules.
// W4 calls rulesForPrompt for prompt layer L3; W6 writes approved proposals
// through writeRuleRevision. The routes in api/routes-rules.ts decide who may
// write; this module only validates and writes in the caller's transaction.
//
// Calculation maths stays in code (packages/contracts/src/calculations.ts).
// A calculation rule's title is its canonical name and fixes its key
// (app_private.calculation_rule_key), so the report reader can pin name,
// source and version exactly as before.
import {
  calculationComparison, calculationName, parseCalculationRule, RULE_KINDS,
  type BusinessRule, type EffectiveCalculation, type RuleKind, type RulePreview, type RuleStatus,
} from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { StaleError } from './knowledge.ts';
import { bad, isoReq, isUuid, notFound, type Row } from './util.ts';
import { assertGuidanceLint, lintRule } from './prompt/lint.ts';

export interface WriteRuleRevision {
  ruleKey: string;
  clientId: string | null;
  /** The head version for (ruleKey, clientId); null when creating. A different head → HttpError 'conflict' (409). */
  baseVersion: number | null;
  kind: RuleKind;
  title: string;
  appliesWhen: string;
  instruction?: string | null;
  params?: Record<string, unknown> | null;
  agents?: string[];
  status?: RuleStatus;
  authorId: string | null;
  sourceProposalId?: string | null;
  restoredVersion?: number | null;
}

export const RULE_KEY_RE = /^[a-z][a-z0-9_.-]{2,80}$/;
export const RULE_INSTRUCTION_MAX = 1200;
export const RULE_HISTORY_LIMIT = 50;
const AGENT_RE = /^[a-z][a-z0-9_]{1,40}$/;
const DEFAULT_AGENTS = ['mother', 'account_analyst'];

export function businessRule(row: Row): BusinessRule {
  return {
    ruleKey: row.rule_key, clientId: row.client_id ?? null, version: Number(row.version), kind: row.kind, title: row.title,
    appliesWhen: row.applies_when, instruction: row.instruction ?? null, params: row.params ?? null, agents: [...(row.agents ?? [])],
    status: row.status, restoredVersion: row.restored_version == null ? null : Number(row.restored_version),
    sourceProposalId: row.source_proposal_id ?? null, migratedFrom: row.migrated_from ?? null, authorId: row.author_id ?? null,
    createdAt: isoReq(row.created_at),
  };
}

/** The key a named calculation must use (mirrors app_private.calculation_rule_key). */
export async function calculationRuleKey(q: Q, name: string): Promise<string> {
  const [row] = await q`select app_private.calculation_rule_key(${name}) as key`;
  return row!.key as string;
}

const lock = (tx: Q, ruleKey: string, clientId: string | null) =>
  tx`select pg_advisory_xact_lock(hashtextextended(${'rule:' + ruleKey + ':' + (clientId ?? 'agency')}, 0))`;

export async function ruleHead(q: Q, ruleKey: string, clientId: string | null): Promise<Row | undefined> {
  const [row] = await q`select * from app.business_rule_head where rule_key=${ruleKey}
    and client_id is not distinct from ${clientId}::uuid`;
  return row;
}

/** Validates (calculation params via calculation_rule_valid), checks baseVersion, inserts the next version. */
export async function writeRuleRevision(tx: Q, input: WriteRuleRevision): Promise<BusinessRule> {
  if (!RULE_KEY_RE.test(input.ruleKey)) throw bad('Rule keys use lower-case letters, digits, ".", "_" and "-" (3 to 81).');
  if (!RULE_KINDS.includes(input.kind)) throw bad('Choose a rule kind.');
  if (input.clientId !== null && !isUuid(input.clientId)) throw bad('Choose a client.');
  if (input.status === 'inherited' && input.clientId === null) throw bad('Only a client override can fall back to the agency rule.');
  const title = input.title.trim();
  // A calculation's title is its canonical name (2 to 40 letters, checked below).
  if (input.kind !== 'calculation' && (title.length < 3 || title.length > 120)) throw bad('Title must be 3 to 120 characters.');
  const appliesWhen = input.appliesWhen.trim();
  if (appliesWhen.length < 3 || appliesWhen.length > 400) throw bad('"Applies when" must be 3 to 400 characters.');
  const agents = [...new Set(input.agents ?? DEFAULT_AGENTS)];
  if (agents.length < 1 || agents.length > 12 || agents.some(a => !AGENT_RE.test(a))) throw bad('Choose the agents this rule applies to.');

  let instruction = input.instruction?.trim() || null;
  let params: Record<string, unknown> | null = input.params ?? null;
  if (input.kind === 'calculation') {
    const rule = parseCalculationRule(params);
    if (!rule) throw bad('Choose a supported calculation.');
    params = rule as unknown as Record<string, unknown>;
    if (calculationName(title) !== title) throw bad('Use the canonical calculation name as the title.');
    if (input.ruleKey !== await calculationRuleKey(tx, title)) throw bad('A calculation key follows from its name.');
  } else {
    if (input.ruleKey.startsWith('calc.')) throw bad('The calc. prefix is reserved for named calculations.');
    if (!instruction || instruction.length > RULE_INSTRUCTION_MAX) throw bad(`Instruction must be 1 to ${RULE_INSTRUCTION_MAX} characters.`);
  }

  // Only an active revision reaches a prompt; retiring or inheriting keeps the old text and must stay possible.
  if ((input.status ?? 'active') === 'active') assertGuidanceLint('rule', lintRule({ title, appliesWhen, instruction }));

  await lock(tx, input.ruleKey, input.clientId);
  // A key keeps its kind in every scope, so a client override always means the same thing.
  const [other] = await tx`select kind from app.business_rule_head where rule_key=${input.ruleKey} and kind<>${input.kind} limit 1`;
  if (other) throw bad('This key already holds a rule of another kind.');
  const head = await ruleHead(tx, input.ruleKey, input.clientId);
  const current = head ? Number(head.version) : null;
  if (current !== input.baseVersion) {
    throw new StaleError(head ? 'This rule changed since you opened it.' : 'This rule does not exist yet.', current);
  }
  if (input.clientId) {
    const [client] = await tx`select 1 from app.client_roster where client_id=${input.clientId}`;
    if (!client) throw notFound('This client is unavailable.');
  }
  const [row] = await tx`insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,instruction,
      params,agents,status,restored_version,source_proposal_id,author_id)
    values (${input.ruleKey},${input.clientId},${(current ?? 0) + 1},${input.kind},${title},${appliesWhen},${instruction},
      ${params === null ? null : JSON.stringify(params)}::text::jsonb,${agents}::text[],${input.status ?? 'active'},
      ${input.restoredVersion ?? null},${input.sourceProposalId ?? null},${input.authorId})
    returning *`;
  return businessRule(row!);
}

/** Prompt layer L3: effective_rules(clientId) whose agents include agentId, ordered by rule key. */
export async function rulesForPrompt(q: Q, clientId: string | null, agentId: string): Promise<BusinessRule[]> {
  const rows = await q`select * from app_private.effective_rules(${clientId}::uuid) r
    where ${agentId}::text = any(r.agents) order by r.rule_key`;
  return rows.map(businessRule);
}

/**
 * Prompt layer L3 for a run without one active client: the client heads that differ from the agency rules, for the
 * given clients only, and only those the user can still see (user_client_access, as card_visible requires). An
 * active head replaces the agency rule with its key for that client; a retired head switches an active agency rule
 * off for that client. Inherited heads change nothing and are left out. Ordered by client, then rule key.
 */
export async function clientOverridesForPrompt(q: Q, userId: string, clientIds: string[], agentIds: string[]): Promise<BusinessRule[]> {
  if (!clientIds.length || !agentIds.length) return [];
  const rows = await q`select h.* from app.business_rule_head h
    where h.client_id = any(${clientIds}::uuid[]) and h.agents && ${agentIds}::text[]
      and exists (select from app.user_client_access a where a.user_id = ${userId}::uuid and a.client_id = h.client_id)
      and (h.status = 'active' or (h.status = 'retired' and exists (select from app.business_rule_head g
        where g.client_id is null and g.rule_key = h.rule_key and g.status = 'active' and g.agents && ${agentIds}::text[])))
    order by h.client_id, h.rule_key`;
  return rows.map(businessRule);
}

/**
 * Every head for the agency and (when given) one client, each marked effective
 * or not. An agency row overridden by the client's row carries overriddenBy
 * (the client id). Retired heads are listed but never effective. An
 * inherited client head (the client went back to the agency default) is
 * listed, never effective, and does not override the agency row.
 */
export async function listRules(q: Q, clientId: string | null): Promise<Array<BusinessRule & { effective: boolean; overriddenBy?: string }>> {
  const rows = await q`select h.*, exists (select from app_private.effective_rules(${clientId}::uuid) e
        where e.rule_key=h.rule_key and e.client_key=h.client_key and e.version=h.version) as effective,
      (select o.client_id from app.business_rule_head o where h.client_id is null and ${clientId}::uuid is not null
        and o.client_id=${clientId}::uuid and o.rule_key=h.rule_key and o.status<>'inherited') as overridden_by
    from app.business_rule_head h
    where h.client_id is null or h.client_id = ${clientId}::uuid
    order by h.rule_key, h.client_id nulls first`;
  return rows.map(r => ({ ...businessRule(r), effective: !!r.effective, ...(r.overridden_by ? { overriddenBy: r.overridden_by as string } : {}) }));
}

export async function ruleHistory(q: Q, ruleKey: string, clientId: string | null): Promise<BusinessRule[]> {
  const rows = await q`select * from app.business_rule_revision where rule_key=${ruleKey}
    and client_id is not distinct from ${clientId}::uuid order by version desc limit ${RULE_HISTORY_LIMIT}`;
  return rows.map(businessRule);
}

/**
 * Calculation preview (moved from calculation-rules.ts previewCalculation).
 * It evaluates the fixed synthetic example only: no client data is read. When
 * a rule key is given, `before` is the definition effective for that client
 * today. Dates are echoed for the reviewer; the example does not depend on them.
 */
export async function previewRule(q: Q, input: { clientId: string; params: unknown; from: string; to: string; ruleKey?: string }):
  Promise<RulePreview> {
  const rule = parseCalculationRule(input.params);
  if (!rule) throw bad('Choose a supported calculation.');
  let before: EffectiveCalculation | null = null;
  if (input.ruleKey) {
    const [row] = await q`select * from app_private.effective_rules(${input.clientId}::uuid)
      where rule_key=${input.ruleKey} and kind='calculation'`;
    const current = row ? parseCalculationRule(row.params) : null;
    if (row && current) before = { source: row.client_id ? 'client' : 'agency', version: Number(row.version), rule: current };
  }
  const after: EffectiveCalculation = { source: 'client', version: (before?.version ?? 0) + 1, rule };
  return { ...calculationComparison(before, after), from: input.from, to: input.to };
}
