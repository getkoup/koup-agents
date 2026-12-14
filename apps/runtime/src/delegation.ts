// Delegated specialist runs started by ask_specialist (build plan 3.5). Owner: W3.
//
// - finishDelegated stores a delegated child's answer as an internal message while
//   the coordinator's run is still waiting for it, so Mira writes the only reply.
// - runLimits sets the per-agent run timeout and the Hermes --run-budget.
// - slotLender decides which running coordinator lends its interactive slot to a
//   delegated child, so two concurrent chats cannot deadlock (see Dispatcher.fill).
import type { DelegatedAnswer } from '@koup-agents/contracts';
import type { Config } from './config.ts';
import type { Q } from './db.ts';
import { nextMessageTime } from './chat-tasks.ts';
import type { Row } from './util.ts';

export interface DelegatedFinish { agentId: string; runId: string; conversationId: string | null }

/** True for a child card created by ask_specialist. */
export const isDelegated = (card: Row): boolean => card.input?.delegated === true && !!card.parent_card_id;

/**
 * Called inside the reply transaction of a successful run, after the conversation row lock and before the chat
 * message is written. Returns true when the card was a delegated child whose answer was stored as an internal
 * message (visibility 'internal', agent_id, card_id): the dispatcher then writes no chat bubble but still commits the
 * run and settles the card. Returns false for every other card (today's path) and for a child whose parent no
 * longer waits for it: the wait timed out (detached), the parent's run ended or the parent already replied. That late
 * answer is then posted as a normal chat bubble.
 */
export async function finishDelegated(tx: Q, card: Row, text: string, ctx: DelegatedFinish): Promise<boolean> {
  if (!isDelegated(card) || !ctx.conversationId) return false;
  // Lock the child: ask_specialist_poll(detach) takes the same lock, so exactly one of them wins.
  const [child] = await tx`select id from app.card where id=${card.id} and conversation_id=${ctx.conversationId} for update`;
  if (!child) return false;
  const [waiting] = await tx`select 1 as ok from app.card c
    join app.run pr on pr.id::text=c.input->>'parent_run_id' and pr.card_id=c.parent_card_id
    join app.card parent on parent.id=c.parent_card_id
    where c.id=${card.id} and c.input->>'delegated'='true'
      and not coalesce((c.output->>'detached')::boolean,false)
      and pr.status in ('starting','running') and parent.status='running'
      and not exists(select from app.message m where m.card_id=c.parent_card_id and m.role='assistant')`;
  if (!waiting) {
    // A late answer while the coordinator is still at work is held back (internal) so it can never appear in the
    // chat before her reply (build plan 8.1, invariant 7): while any run of her card is active, while her card is
    // queued to retry (a failed run whose retry has not started yet) and while it is running without a reply.
    // releaseHeld posts it afterwards.
    const [busy] = await tx`select 1 as ok from app.card c join app.card parent on parent.id=c.parent_card_id
      where c.id=${card.id} and ${parentBusy(tx)}`;
    if (!busy) return false;
    await tx`update app.card set output=coalesce(output,'{}'::jsonb) || '{"held_for_parent":true}'::jsonb where id=${card.id}`;
  }
  await tx`insert into app.message (conversation_id, role, agent_id, run_id, card_id, content, visibility, created_at)
    values (${ctx.conversationId}, 'assistant', ${ctx.agentId}, ${ctx.runId}, ${card.id}, ${text || '(no answer)'}, 'internal',
      ${nextMessageTime(tx as never, ctx.conversationId)})`;
  return true;
}

/**
 * SQL condition, true while the coordinator card (the row aliased `parent`) is still at work: any of its runs is
 * starting or running, the card is queued (to retry after a failed run), or the card is running without a reply yet
 * (claimed, run not registered). A running card that already replied is only settling: her reply is in the chat.
 */
const parentBusy = (tx: Q) => tx`(exists(select from app.run pr where pr.card_id=parent.id and pr.status in ('starting','running'))
    or parent.status='queued'
    or (parent.status='running' and not exists(select from app.message pm where pm.card_id=parent.id and pm.role='assistant')))`;

/**
 * Posts held late answers (see finishDelegated) as chat bubbles once their coordinator is no longer at work (see
 * parentBusy), after anything she wrote. With parentCardId only that coordinator's children; without it, every
 * conversation (the sweep, which covers failed, cancelled and expired coordinator cards). Returns the posted messages
 * so the caller can announce them.
 */
export async function releaseHeld(tx: Q, parentCardId?: string): Promise<Row[]> {
  const held = await tx`select m.id, m.conversation_id from app.message m
    join app.card c on c.id=m.card_id and c.conversation_id=m.conversation_id
    join app.card parent on parent.id=c.parent_card_id
    where m.visibility='internal' and m.role='assistant' and c.output->>'held_for_parent'='true'
      and ${parentCardId ? tx`c.parent_card_id=${parentCardId}` : tx`true`}
      and not ${parentBusy(tx)}
    order by m.created_at, m.id`;
  const posted: Row[] = [];
  for (const h of held) {
    const [m] = await tx`update app.message set visibility='chat', created_at=${nextMessageTime(tx as never, h.conversation_id)}
      where id=${h.id} and visibility='internal' returning *`;
    if (m) posted.push(m);
  }
  return posted;
}

/**
 * The full answer a delegated specialist gave, for the person who asked (the chat's tool event keeps 500 characters).
 * Only for that person's own chat and card family, while they can still see the chat and both cards, and only while
 * every read behind the answer would still reach Mira for them: the same evidence and client checks that hide an
 * earlier answer from the conversation history (53_context.sql). Anything else is "not found", never a reason.
 */
export async function delegatedAnswer(q: Q, user: string, chat: string, cardId: string): Promise<DelegatedAnswer | null> {
  const [row] = await q`select child.id, child.agent_id, m.content
    from app.card child
    join app.card parent on parent.id=child.parent_card_id and parent.conversation_id=child.conversation_id
    join app.message m on m.card_id=child.id and m.conversation_id=child.conversation_id
      and m.role='assistant' and m.agent_id=child.agent_id
    where child.id=${cardId} and child.conversation_id=${chat} and child.input->>'delegated'='true'
      and child.acting_user_id=${user} and parent.acting_user_id=${user} and child.status='done'
      and app_private.conversation_visible(${user},${chat})
      and app_private.card_access_ok(child) and app_private.card_access_ok(parent)
      and not exists(select from app.answer_evidence e where e.card_id=child.id
        and ((e.client_id is not null and not exists(select from app.user_client_access a
              where a.user_id=${user} and a.client_id=e.client_id))
          or not app_private.evidence_allowed(${user},parent.agent_id,e.agent_id,e.tool,e.client_id,e.args,e.created_at)))
    order by m.created_at desc, m.id desc limit 1`;
  return row ? { cardId: row.id, agentId: row.agent_id, answer: row.content } : null;
}

export interface RunLimits { timeoutMs: number; runBudgetSeconds: number | null }

/** Hermes --run-budget per role (build plan 3.5 step 6): it stays below the run timeout. */
export const RUN_BUDGET_SECONDS = { coordinator: 450, specialist: 280 } as const;

/**
 * Per-agent run timeout and Hermes --run-budget (build plan 3.5 step 6).
 * - Timeout: the agent's own timeout_ms (every agent row has one, default 300 s), else KOUP_RUN_TIMEOUT_MS. A
 *   per-agent override in cfg.agentRunTimeoutMs (KOUP_MOTHER_RUN_TIMEOUT_MS, 480 s) is a floor: the coordinator must
 *   outlive a specialist wait of up to 280 s plus her own work.
 * - Budget: 450 s for mother and 280 s for specialists, and always at least 20 s below the timeout.
 */
export function runLimits(cfg: Pick<Config, 'runTimeoutMs'> & Partial<Pick<Config, 'agentRunTimeoutMs'>>, agent: Row): RunLimits {
  const override = cfg.agentRunTimeoutMs?.[String(agent.id)] ?? 0;
  const timeoutMs = Math.max(Number(agent.timeout_ms) || cfg.runTimeoutMs, override);
  const base = agent.id === 'mother' ? RUN_BUDGET_SECONDS.coordinator : RUN_BUDGET_SECONDS.specialist;
  const runBudgetSeconds = Math.max(1, Math.min(base, Math.floor(timeoutMs / 1000) - 20));
  return { timeoutMs, runBudgetSeconds };
}

/**
 * Slot lending (build plan 3.5 step 3). A coordinator blocked in ask_specialist holds an interactive slot while its
 * delegated child waits for one. With maxInteractive=2 and two such chats, nobody could ever start. The child
 * therefore runs on its parent's slot: `lenders` lists the running interactive cards in this process that can lend
 * (not yet lending), and `borrowed` the parents whose slot is in use by a child, which runningCounts skips.
 */
export interface SlotHolder { cardId: string; interactive: boolean; code: boolean; lentBy?: string | null }

export function borrowed(active: Iterable<SlotHolder>): Set<string> {
  const all = [...active];
  const ids = new Set(all.map(a => a.cardId));
  return new Set(all.flatMap(a => (a.lentBy && ids.has(a.lentBy) ? [a.lentBy] : [])));
}

export function lenders(active: Iterable<SlotHolder>): string[] {
  const all = [...active];
  const lending = borrowed(all);
  return all.filter(a => a.interactive && !a.code && !a.lentBy && !lending.has(a.cardId)).map(a => a.cardId);
}
