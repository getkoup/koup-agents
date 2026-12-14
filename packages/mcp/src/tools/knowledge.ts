// search_knowledge, get_knowledge and list_rules tools (build plan 3.2).
// Owner: W5. Stub created by W1: every handler throws "not implemented" until
// the owner fills it in. The tool is also switched off in
// app_private.tool_allowed (15_permissions.sql) until then.
import type { Tx } from '../db';
import { ToolError } from '../errors';
import type { GetKnowledgeArgs, KnowledgeToolEntry, ListRulesArgs, ListRulesResult, SearchKnowledgeArgs, SearchKnowledgeResult, Unavailable } from '@koup-agents/contracts';

/** search_knowledge: agency entries plus entries for client_id if it is in scope, ranked by ts_rank_cd. */
export async function searchKnowledge(_tx: Tx, _args: SearchKnowledgeArgs): Promise<SearchKnowledgeResult> {
  throw new ToolError('INVALID', 'not implemented');
}

/** get_knowledge: one entry, or Unavailable NOT_FOUND. */
export async function getKnowledge(_tx: Tx, _args: GetKnowledgeArgs): Promise<KnowledgeToolEntry | Unavailable> {
  throw new ToolError('INVALID', 'not implemented');
}

/** list_rules: effective_rules for the client, filtered by agents @> {caller}. */
export async function listRules(_tx: Tx, _args: ListRulesArgs): Promise<ListRulesResult> {
  throw new ToolError('INVALID', 'not implemented');
}
