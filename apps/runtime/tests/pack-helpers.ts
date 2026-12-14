// Shared helpers for tests that check what an earlier chat turn passes to the next run.
// Chat no longer resumes a model session or re-resolves report references: the next
// run gets the access-checked conversation, with evidence footers, as prefill (W2).
import { HIDDEN_ANSWER_TEXT } from '@koup-agents/contracts';
import { buildContextPack } from '../src/context/pack';
import type { Q } from '../src/db';
import type { Row } from '../src/util';

export { HIDDEN_ANSWER_TEXT };

/** What the MCP evidence hook records after a successful data tool call. */
export async function evidence(q: Q, run: string, tool: string, args: object, period: object | null = null, digest = 'fixture digest') {
  await q`insert into app.answer_evidence(run_id,card_id,conversation_id,agent_id,client_id,tool,args,period,digest)
    select r.id, r.card_id, c.conversation_id, r.agent_id,
      case when ${JSON.stringify(args)}::jsonb->>'client_id' ~ '^[0-9a-f-]{36}$' then (${JSON.stringify(args)}::jsonb->>'client_id')::uuid end,
      ${tool}, ${JSON.stringify(args)}::jsonb, ${period ? JSON.stringify(period) : null}::jsonb, ${digest}
    from app.run r join app.card c on c.id=r.card_id where r.id=${run}`;
}

/** The prefill the given card's next run would get, as one string. */
export async function packText(q: Q, card: Row, agentId: string = card.agent_id) {
  return (await buildContextPack(q, card, agentId)).messages.map(m => m.role + ': ' + m.content).join('\n');
}
