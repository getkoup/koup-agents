// Human-side card actions: completing a human task, and recording a follow-up outcome (same effect as complete_follow_up).
import { audit } from './audit.ts';
import { cardEvent, createCard } from './cards.ts';
import { db } from './db.ts';
import { recordFollowUpOutcome as dbRecordFollowUpOutcome } from '@koup-agents/db';
import { publish, TOPIC } from './hub.ts';
import { conflict, notFound, bad, type Row } from './util.ts';

export type Verdict = 'helped' | 'not_helping' | 'inconclusive_no_data';

export async function recordFollowUpOutcome(cardId: string, verdict: Verdict, evidence: string, clientMessage: string | null, byUserId: string): Promise<void> {
  const q = db();
  const [cur] = await q`select kind, status from app.card where id = ${cardId}`;
  if (!cur) throw notFound('Card not found.');
  if (cur.kind !== 'follow_up') throw bad('Only follow-up cards take an outcome.');
  if (['done', 'failed', 'cancelled'].includes(cur.status)) throw conflict('This follow-up is already finished.');
  // One implementation for tool and human: packages/db (app_private.follow_up_outcome).
  const msg = verdict === 'helped' ? (clientMessage ?? evidence.slice(0, 600)) : clientMessage;
  try {
    await q.begin((tx) => dbRecordFollowUpOutcome(tx, { cardId, verdict, evidence, clientMessage: msg, userId: byUserId }));
  } catch (e) {
    const m = String((e as Error).message ?? '');
    if (m.startsWith('INVALID')) throw bad(m.replace(/^INVALID:\s*/, ''));
    throw e;
  }
  await audit(q, { actorKind: 'user', actorUserId: byUserId, action: 'card_create', targetType: 'follow_up', targetId: cardId, outcome: 'info', details: { verdict } });
  publish(TOPIC.card);
}

export async function completeHumanTask(card: Row, byUserId: string, note: string, assets: { label: string; url: string }[] | undefined, handoffTo: string | undefined): Promise<void> {
  const q = db();
  await q.begin(async (tx) => {
    const [cur] = await tx`select * from app.card where id = ${card.id} for update`;
    if (!cur || ['done', 'failed', 'cancelled'].includes(cur.status)) throw conflict('This card is already finished.');
    await tx`update app.card set status = 'done', output = coalesce(output, '{}'::jsonb) || ${tx.json({ note, assets: assets ?? [], completedBy: byUserId } as never)},
             finished_at = now(), progress = null, updated_at = now() where id = ${card.id}`;
    await cardEvent(tx, card.id, 'output', 'user', byUserId, { note, assets: assets ?? [] });
    if (handoffTo) {
      const [rule] = await tx`select 1 as ok from app.handoff_rule where from_agent = ${card.agent_id} and to_agent = ${handoffTo}`;
      if (!rule) throw bad(`A hand-off from ${card.agent_id} to ${handoffTo} is not allowed.`);
      const [target] = await tx`select kind from app.agent where id = ${handoffTo}
        and app_private.agent_level(${cur.acting_user_id},id) >= case when kind='human' then 2 else 1 end
        and app_private.agent_level(${byUserId},id) >= case when kind='human' then 2 else 1 end`;
      if (!target) throw bad('This handoff needs access to the receiving specialist.');
      await createCard(tx, {
        kind: target?.kind === 'human' ? 'human_task' : 'handoff', agentId: handoffTo, clientId: card.client_id, title: `From ${card.agent_id}: ${card.title}`.slice(0, 160),
        // Carry the task's own brief forward: the person's note alone (often "done") leaves the next agent guessing.
        input: {
          brief: `${note}\n\nOriginal brief:\n${String((cur.input as { brief?: unknown } | null)?.brief ?? '')}`.slice(0, 4000),
          data: { assets: assets ?? [], original: (cur.input as { data?: unknown } | null)?.data ?? null },
        }, origin: 'handoff', actingUserId: card.acting_user_id, clientScope: card.client_scope,
        parentCardId: card.id, rootCardId: card.root_card_id ?? card.id, changeRequestId: card.change_request_id, actor: { kind: 'user', id: byUserId },
      });
    }
  });
  publish(TOPIC.card);
}
