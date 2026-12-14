// Conversation context pack (build plan 3.4). Owner: W2.
//
// W1 STUB: returns no messages, so the runner writes no prefill.json and sets
// no HERMES_PREFILL_MESSAGES_FILE (today's behaviour). W2 reads app.message and
// app.answer_evidence for the card's conversation, rechecks visibility and
// client access per turn, and trims to budget (DEFAULT_CONTEXT_BUDGET).
import type { ContextBudget, ContextPack, PrefillMessage } from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import type { Row } from '../util.ts';

export type { ContextBudget, ContextPack, PrefillMessage };

export async function buildContextPack(_q: Q, _card: Row, _agentId: string, _budget?: ContextBudget): Promise<ContextPack> {
  return { messages: [], omittedTurns: 0, chars: 0 };
}
