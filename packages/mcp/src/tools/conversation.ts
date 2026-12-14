// conversation_history tool (build plan 3.2, 3.4). Owner: W2.
//
// The access-checked reader lives in SQL (app_private.conversation_turns in
// packages/db/repeatable/53_context.sql) and is shared with the runtime context
// pack, so the tool can never return more than the pack was allowed to show.
import type { ConversationHistoryArgs, ConversationHistoryResult } from '@koup-agents/contracts';
import { callFn, type Tx } from '../db';

/** conversation_history: earlier turns visible to the acting user now, evidence only for clients in current scope. */
export async function conversationHistory(tx: Tx, args: ConversationHistoryArgs): Promise<ConversationHistoryResult> {
  return callFn(tx, 'conversation_history', args);
}
