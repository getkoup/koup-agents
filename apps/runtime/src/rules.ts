// Business rules (build plan 3.1, 3.6). Owner: W5. W4 calls rulesForPrompt for
// prompt layer L3; W6 writes approved proposals through writeRuleRevision.
//
// W1 STUBS: no rules yet. W5 replaces the bodies.
import type { BusinessRule, RuleKind } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { HttpError } from './util.ts';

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
  status?: 'active' | 'retired';
  authorId: string | null;
  sourceProposalId?: string | null;
  restoredVersion?: number | null;
}

/** Validates (calculation params via calculation_rule_valid), checks baseVersion, inserts the next version. */
export async function writeRuleRevision(_tx: Q, _input: WriteRuleRevision): Promise<BusinessRule> {
  throw new HttpError('internal', 'Business rule revisions are not available yet.');
}

/** Prompt layer L3: effective_rules(clientId) whose agents include agentId, ordered by rule key. */
export async function rulesForPrompt(_q: Q, _clientId: string | null, _agentId: string): Promise<BusinessRule[]> {
  return [];
}
