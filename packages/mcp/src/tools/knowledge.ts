// search_knowledge, get_knowledge and list_rules tools (build plan 3.2; W5).
// All three read through security definer functions in 50_knowledge.sql, which
// check the run token, the tool grant and the client scope.
import { callFn, type Tx } from '../db';
import { unavailable } from '../unavailable';
import type { GetKnowledgeArgs, KnowledgeToolEntry, ListRulesArgs, ListRulesResult, SearchKnowledgeArgs, SearchKnowledgeResult, Unavailable } from '@koup-agents/contracts';

/** search_knowledge: agency entries plus entries for client_id if it is in scope, ranked by ts_rank_cd. */
export async function searchKnowledge(tx: Tx, args: SearchKnowledgeArgs): Promise<SearchKnowledgeResult> {
  return callFn(tx, 'search_knowledge', args);
}

/** get_knowledge: one entry, or Unavailable NOT_FOUND. */
export async function getKnowledge(tx: Tx, args: GetKnowledgeArgs): Promise<KnowledgeToolEntry | Unavailable> {
  const entry = await callFn(tx, 'get_knowledge', args) as KnowledgeToolEntry | null;
  return entry ?? unavailable('NOT_FOUND', 'No knowledge entry with that id is available to you.',
    { fix: 'Use search_knowledge to find the entry id.' });
}

/** list_rules: effective_rules for the client, filtered by agents @> {caller}. */
export async function listRules(tx: Tx, args: ListRulesArgs): Promise<ListRulesResult> {
  return callFn(tx, 'list_rules', args);
}
