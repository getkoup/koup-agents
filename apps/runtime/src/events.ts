import type { StreamEvent } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { publish, TOPIC } from './hub.ts';
import { scrubDeep } from './util.ts';

export interface EventCtx { runId?: string | null; cardId?: string | null; conversationId?: string | null }

/** Persist a stream event (run_event) and wake SSE listeners. Returns the seq. */
export async function emitRunEvent(q: Q, ev: StreamEvent, ctx: EventCtx): Promise<number> {
  const data = scrubDeep(ev);
  // The stream uses seq as its cursor. Hold this conversation's lock until
  // commit, before allocating seq, so another tab cannot skip a slower writer.
  const ordering = ctx.conversationId
    ? q`from (select pg_advisory_xact_lock(hashtextextended(${ctx.conversationId}::text, 0))) as turn`
    : q``;
  const [r] = await q`insert into app.run_event (run_id,card_id,conversation_id,type,data)
    select ${ctx.runId ?? null},${ctx.cardId ?? null},${ctx.conversationId ?? null},${ev.type},${q.json(data as never)}
    ${ordering} returning seq`;
  publish(TOPIC.runEvent, { conversationId: ctx.conversationId ?? null, seq: Number(r!.seq) });
  return Number(r!.seq);
}
