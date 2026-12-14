import type { ChatTask } from '@koup-agents/contracts';
import { cardEvent } from './cards.ts';
import { db, type Q, type Tx } from './db.ts';
import { publish, TOPIC } from './hub.ts';
import { isKillSwitchOn } from './settings.ts';
import { conflict, HttpError, iso, notFound } from './util.ts';

// Once work leaves the card, another execution could create a duplicate assignment,
// proposal or message. Unknown tools are treated as writes, even after a timeout.
const SAFE_TO_REPEAT = [
  'koup_context','list_clients','resolve_client','describe_data','query_data','report','booking_counts',
  'read_board','get_card','update_my_card','record_finding','check_access','read_client_group',
];

export async function repeatable(q: Q, cardId: string): Promise<boolean> {
  const [row] = await q`select not exists(select from app.card where parent_card_id=${cardId})
    and not exists(select from app.message where card_id=${cardId} and role='assistant')
    and not exists(select from app.client_group_message where card_id=${cardId})
    and not exists(select from app.change_request where proposed_by_card_id=${cardId})
    and not exists(select from app.run_event where card_id=${cardId} and type in ('tool.started','tool.completed')
      and not (coalesce(data->>'name','')=any(${SAFE_TO_REPEAT}::text[]))) as safe`;
  return row?.safe === true;
}

// Lock before accepting a follow-up or retry so two tabs cannot start the same attempt.
export async function lockConversation(q: Q, conversationId: string, userId: string) {
  const [conv] = await q`select * from app.conversation where id=${conversationId} and user_id=${userId}
    and app_private.conversation_visible(${userId},id) for update`;
  if (!conv) throw notFound('No such conversation.');
  if (await isKillSwitchOn(q)) throw new HttpError('kill_switch', 'The kill switch is on. Messages are paused.');
  return conv;
}

// Acquire the conversation row lock in a preceding statement so this insert
// sees the last committed message, including replies and cardless refusals.
// Older question cards could be timestamped after their user messages.
export function nextMessageTime(tx: Tx, conversationId: string) {
  return tx`greatest(clock_timestamp(), greatest(
    (select max(created_at) from app.message where conversation_id=${conversationId}),
    (select max(created_at) from app.card where conversation_id=${conversationId} and kind='question'
      and parent_card_id is null and root_card_id is null)
  ) + interval '1 microsecond')`;
}

export async function chatTasks(q: Q, conversationId: string, userId: string): Promise<ChatTask[]> {
  const rows = await q`select c.id, c.agent_id, root.input->>'messageId' as message_id,c.attempts,c.not_before,
    c.parent_card_id, c.status, c.lease_owner, last_run.id as run_id, last_run.status as run_status,
    case when c.status='failed' then app_private.card_access_ok(c) else false end as allowed,
    -- Display hint only, with no message content. The coaching endpoint
    -- rechecks the full correction lineage and grants when it is opened.
    (c.status='done' and root.status in ('waiting_child','done')
      and jsonb_typeof(root.input->'correctionOf')='string' and last_run.status='succeeded'
      and exists(select from app.message m where m.run_id=last_run.id and m.card_id=c.id
        and m.conversation_id=c.conversation_id and m.role='assistant' and m.visibility='chat')
      and not exists(select from app.run_event e where e.run_id=last_run.id and e.type='route')) as revised,
    (select m.id::text from app.message m where m.conversation_id=${conversationId} and m.role='user'
      order by m.created_at desc, m.id desc limit 1) as latest
    from app.card c join app.card root on root.id=coalesce(c.root_card_id,c.id)
    left join lateral (select r.id,r.status from app.run r where r.card_id=c.id
      order by r.started_at desc,r.id desc limit 1) last_run on true
    where c.conversation_id=${conversationId} and c.acting_user_id=${userId} and c.kind in ('question','handoff')
      and root.conversation_id=c.conversation_id and root.acting_user_id=c.acting_user_id
      and root.origin='user' and root.input ? 'messageId'
      and app_private.conversation_visible(${userId},${conversationId})
    order by c.created_at desc,c.id desc limit 400`;
  const tasks: ChatTask[] = [];
  const active = rows.some(r => ['running','queued'].includes(r.status) || r.status === 'waiting_child' && r.lease_owner);
  for (const row of rows.reverse()) {
    const status = row.status === 'waiting_child' ? (row.lease_owner ? 'running' : 'done') : row.status;
    const eligible = !active && status === 'failed' && row.allowed && row.message_id === row.latest &&
      ['failed','timed_out'].includes(row.run_status) && row.attempts < 10;
    tasks.push({
      cardId:row.id, userMessageId:row.message_id, agentId:row.agent_id, status, runId:row.run_id,
      attempts:row.attempts, retryAt:status === 'queued' && row.attempts ? iso(row.not_before) : null,
      canRetry:eligible ? await repeatable(q,row.id) : false,
      canRemove:status === 'queued' && !row.parent_card_id && !row.attempts,
      ...(row.revised === true && { revised:true as const }),
    });
  }
  return tasks;
}

export async function retryQuestion(conversationId: string, userId: string, cardId: string, runId: string) {
  const result = await db().begin(async tx => {
    await lockConversation(tx, conversationId, userId);
    const task = (await chatTasks(tx, conversationId, userId)).find(t => t.cardId === cardId);
    if (!task || task.runId !== runId) throw notFound('This attempt is no longer available.');
    if (!task.canRetry) throw conflict('This attempt cannot be resumed. Check Activity for the latest work.');
    const [updated] = await tx`update app.card c set status='queued',not_before=null,finished_at=null,
      last_error=null,lease_owner=null,lease_expires_at=null,max_attempts=greatest(max_attempts,attempts+1),updated_at=now()
      where c.id=${cardId} and c.status='failed' and c.attempts=${task.attempts}
        and app_private.card_access_ok(c) returning id`;
    if (!updated) throw conflict('This task has already changed.');
    await cardEvent(tx, cardId, 'retry', 'user', userId, { runId, attempt:task.attempts });
    return { cardId };
  });
  publish(TOPIC.card);
  return result;
}

export async function removeQueuedQuestion(conversationId: string, userId: string, cardId: string) {
  await db().begin(async tx => {
    const [updated] = await tx`update app.card set status='cancelled',finished_at=now(),updated_at=now()
      where id=${cardId} and conversation_id=${conversationId} and acting_user_id=${userId}
        and kind='question' and interactive and parent_card_id is null and status='queued' and attempts=0
        and app_private.conversation_visible(${userId},${conversationId}) returning id`;
    if (!updated) throw conflict('This message is no longer queued.');
    await cardEvent(tx, cardId, 'status', 'user', userId, { to:'cancelled' });
  });
  publish(TOPIC.card);
  return { ok:true };
}
