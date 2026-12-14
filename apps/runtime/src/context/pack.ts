// Conversation context pack (build plan 3.4). Owner: W2.
//
// Chat runs never resume a model session. Every run gets the conversation as
// prefill messages, read through app_private.conversation_turns, which rechecks
// on every call that the conversation is visible to the acting user and hides
// any turn that touched a client or a tool the user can no longer use. The
// conversation_history MCP tool reads through the same function.
import { DEFAULT_CONTEXT_BUDGET, HIDDEN_ANSWER_TEXT, type ContextBudget, type ContextPack, type PrefillMessage } from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import type { Row } from '../util.ts';
import { evidenceFooter, type EvidenceRow } from './evidence.ts';

export type { ContextBudget, ContextPack, PrefillMessage };

/** Messages read per run. Older turns stay reachable through conversation_history. */
export const PACK_ROWS = 200;
/** One long answer must not push every other turn out of the pack. */
export const MESSAGE_MAX = 6000;
const TRUNCATED = '… [truncated; call conversation_history for the full text]';

export const omittedNote = (n: number): PrefillMessage[] => [
  { role: 'user', content: `${n} earlier turn${n === 1 ? '' : 's'} omitted; call conversation_history for them.` },
  { role: 'assistant', content: 'Noted.' },
];

const size = (messages: PrefillMessage[]) => messages.reduce((n, m) => n + m.content.length, 0);

export async function buildContextPack(q: Q, card: Row, agentId: string, budget: ContextBudget = DEFAULT_CONTEXT_BUDGET): Promise<ContextPack> {
  if (!card.conversation_id || !card.acting_user_id) return { messages: [], omittedTurns: 0, chars: 0 };
  const rows = await q<{ role: 'user' | 'assistant'; content: string; hidden: boolean; evidence: EvidenceRow[] }[]>`
    select t.role, t.content, t.hidden, t.evidence
    from app_private.conversation_turns(${card.acting_user_id}::uuid, ${card.conversation_id}::uuid, ${agentId},
      (select r.agent_id from app.card r where r.id=coalesce(${card.root_card_id ?? null}::uuid, ${card.id}::uuid)),
      ${card.client_scope ?? null}::uuid[], app_private.card_anchor_message(${card.id}::uuid),
      ${card.parent_card_id != null}, null, ${PACK_ROWS}) t order by t.pos`;
  return packTurns(toTurns(rows.reverse()), budget);
}

/** Oldest first. A turn is one user message and the answers after it. */
export function toTurns(rows: { role: 'user' | 'assistant'; content: string; hidden?: boolean; evidence?: EvidenceRow[] | null }[]): PrefillMessage[][] {
  const turns: PrefillMessage[][] = [];
  for (const r of rows) {
    let content = r.hidden ? HIDDEN_ANSWER_TEXT : String(r.content ?? '');
    if (content.length > MESSAGE_MAX) content = content.slice(0, MESSAGE_MAX - TRUNCATED.length) + TRUNCATED;
    if (r.role === 'assistant' && !r.hidden) {
      const footer = evidenceFooter(r.evidence);
      if (footer) content += '\n\n' + footer;
    }
    const last = turns.at(-1);
    if (r.role === 'user' || !last) turns.push([]);
    const turn = turns.at(-1)!;
    const prev = turn.at(-1);
    // Merge consecutive messages of one role so the prefill alternates.
    if (prev && prev.role === r.role) prev.content += '\n\n' + content;
    else turn.push({ role: r.role, content });
  }
  return turns;
}

/**
 * Trim to budget. Oldest turns drop first; the first user turn is kept if it
 * fits. Dropped turns are noted by a synthetic user/assistant pair placed where
 * they were, so the model knows to call conversation_history for them.
 */
export function packTurns(turns: PrefillMessage[][], budget: ContextBudget = DEFAULT_CONTEXT_BUDGET): ContextPack {
  const sizes = turns.map(size);
  const total = sizes.reduce((a, b) => a + b, 0);
  let kept: number[];
  if (total <= budget.chars && turns.length <= budget.turns) kept = turns.map((_, i) => i);
  else {
    // Reserve room for the note, with the largest count it could carry.
    let chars = budget.chars - size(omittedNote(turns.length));
    let slots = budget.turns;
    kept = [];
    const firstIsUser = turns[0]?.[0]?.role === 'user';
    if (firstIsUser && turns.length > 1 && slots > 1 && sizes[0]! <= chars) { kept.push(0); chars -= sizes[0]!; slots--; }
    const recent: number[] = [];
    for (let i = turns.length - 1; i >= (kept.length ? 1 : 0) && slots > 0 && sizes[i]! <= chars; i--) {
      recent.unshift(i); chars -= sizes[i]!; slots--;
    }
    kept.push(...recent);
  }
  const omittedTurns = turns.length - kept.length;
  const messages: PrefillMessage[] = [];
  let previous = -1;
  for (const i of kept) {
    if (omittedTurns && i !== previous + 1) messages.push(...omittedNote(omittedTurns));
    messages.push(...turns[i]!.map(m => ({ ...m })));
    previous = i;
  }
  if (omittedTurns && previous !== turns.length - 1) messages.push(...omittedNote(omittedTurns));
  // The current question follows on stdin: start with a user message and end with an answer.
  if (messages[0]?.role === 'assistant') messages.unshift({ role: 'user', content: '(earlier conversation)' });
  if (messages.at(-1)?.role === 'user') messages.push({ role: 'assistant', content: '(no answer was recorded for this message)' });
  return { messages, omittedTurns, chars: size(messages) };
}
