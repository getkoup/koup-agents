// conversation_history tool (build plan 3.2, 3.4).
// Owner: W2. Stub created by W1: every handler throws "not implemented" until
// the owner fills it in. The tool is also switched off in
// app_private.tool_allowed (15_permissions.sql) until then.
import type { Tx } from '../db';
import { ToolError } from '../errors';
import type { ConversationHistoryArgs, ConversationHistoryResult } from '@koup-agents/contracts';

/** conversation_history: earlier turns visible to the acting user now, evidence only for clients in current scope. */
export async function conversationHistory(_tx: Tx, _args: ConversationHistoryArgs): Promise<ConversationHistoryResult> {
  throw new ToolError('INVALID', 'not implemented');
}
