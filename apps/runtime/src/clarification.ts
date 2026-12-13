import { reportHistory } from './report-events.ts';
import type { Q } from './db.ts';
import { isUuid, type Row } from './util.ts';

export interface Clarification {
  request: string;
  previousPeriod?: { from: string; to: string };
}

// Carry only the person's unresolved question and a prior report period across a scope
// change. Never give the scoped child its unscoped parent card or its tool results.
export async function clarification(q: Q, card: Row): Promise<Clarification | undefined> {
  const id: unknown = card.input?.messageId;
  if (!isUuid(id) || !card.conversation_id || card.kind !== 'question' || card.origin !== 'user' ||
      !card.interactive || (card.input?.intent && card.input.intent !== 'ask')) return;
  const [row] = await q`
    with previous as (
      select m.id, m.role, m.content, m.agent_id, m.author_user_id, m.created_at
      from app.message now_msg join app.message m on m.conversation_id=now_msg.conversation_id and m.created_at < now_msg.created_at
      where now_msg.id=${id} and now_msg.conversation_id=${card.conversation_id} and now_msg.role='user'
        and now_msg.author_user_id=${card.acting_user_id}
        and app_private.conversation_visible(${card.acting_user_id},now_msg.conversation_id)
      order by m.created_at desc,m.id desc limit 2
    )
    select left(p.content,2000) as question,p.created_at
    from previous p join previous reply on reply.created_at>p.created_at
    where p.role='user' and p.author_user_id=${card.acting_user_id} and reply.role='assistant' and reply.agent_id='mother'
      and trim(reply.content)='No client by that name in your accounts.'
      and exists(select from app.card old where old.conversation_id=${card.conversation_id}
        and old.input->>'messageId'=p.id::text
        and old.agent_id='mother' and (old.client_id is null or old.client_id=${card.client_id ?? null}))`;
  if (!row?.question) return;
  const history = await reportHistory(q,card.acting_user_id,card.conversation_id,{before:row.created_at});
  const previousPeriod = history.reverse().find(r => r.period && (!card.client_id || r.input.client_id === card.client_id))?.period;
  return { request: row.question, previousPeriod };
}

/** Only registry metadata reaches the model. No prior output, contact values or unscoped card content. */
export async function recentReports(q: Q, card: Row) {
  if (card.kind !== 'question' || card.origin !== 'user' || !card.conversation_id || !card.created_at) return;
  const prior = await reportHistory(q,card.acting_user_id,card.conversation_id,{before:card.created_at});
  const allowed = prior.reverse().filter(r => isUuid(r.input.client_id)
    && (!card.client_id || r.input.client_id === card.client_id)
    && (!card.client_scope || card.client_scope.includes(r.input.client_id)));
  return allowed.slice(0,5).map(({seq,input,period}) => ({
    reportNumber:seq, client_id:input.client_id, name:input.name, ...period, dimension:input.dimension,
    ...(input.entity ? {entity:input.entity} : {}), ...(input.level ? {level:input.level} : {}),
    ...(input.statuses ? {statuses:input.statuses} : {}),
    ...(input.stale_days ? {stale_days:input.stale_days} : {}),
    ...(input.task_stage ? {task_stage:input.task_stage} : {}),
    ...(input.limit !== undefined ? {limit:input.limit} : {}),
    ...(input.offset !== undefined ? {offset:input.offset} : {}),
  }));
}
