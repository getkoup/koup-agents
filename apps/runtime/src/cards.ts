import type { CardDetail, CardKind, CardOrigin, CardStatus } from '@koup-agents/contracts';
import type { Q } from './db.ts';
import { publish, TOPIC } from './hub.ts';
import { CARD_COLUMNS, CARD_FROM, mapCard, mapCardEvent, mapRun } from './mappers.ts';
import { scrubDeep, type Row } from './util.ts';

export interface NewCard {
  kind: CardKind;
  agentId: string;
  clientId: string | null;
  title: string;
  input?: Record<string, unknown>;
  origin: CardOrigin;
  actingUserId: string;
  clientScope: string[] | null;
  parentCardId?: string | null;
  rootCardId?: string | null;
  conversationId?: string | null;
  turnCreatedAt?: string; // Keep the user message's PostgreSQL microseconds out of JS Date.
  interactive?: boolean;
  status?: CardStatus;
  notBefore?: Date | null;
  changeRequestId?: string | null;
  dailyRunId?: string | null;
  createdByUserId?: string | null;
  actor?: { kind: 'agent' | 'user' | 'system'; id: string | null };
}

export async function cardEvent(q: Q, cardId: string, type: string, actorKind: 'agent' | 'user' | 'system', actorId: string | null, data: Record<string, unknown> = {}): Promise<void> {
  await q`insert into app.card_event (card_id, type, actor_kind, actor_id, data) values (${cardId}, ${type}, ${actorKind}, ${actorId}, ${q.json(scrubDeep(data) as never)})`;
}

export async function createCard(q: Q, c: NewCard): Promise<string> {
  const interactive = c.interactive ?? false;
  const [r] = await q`
    insert into app.card (kind, status, agent_id, client_id, title, input, origin, acting_user_id, client_scope, parent_card_id, root_card_id,
                          conversation_id, change_request_id, daily_run_id, interactive, priority, max_attempts, not_before, created_by_user_id, created_at)
    values (${c.kind}, ${c.status ?? 'queued'}, ${c.agentId}, ${c.clientId}, ${c.title.slice(0, 160)}, ${q.json((c.input ?? {}) as never)}, ${c.origin},
            ${c.actingUserId}, ${c.clientScope}, ${c.parentCardId ?? null}, ${c.rootCardId ?? null}, ${c.conversationId ?? null},
            ${c.changeRequestId ?? null}, ${c.dailyRunId ?? null}, ${interactive}, ${interactive ? 0 : 10}, ${interactive ? 1 : 3},
            ${c.notBefore ?? null}, ${c.createdByUserId ?? null}, coalesce(${c.turnCreatedAt ?? null}::text::timestamptz, clock_timestamp()))
    returning id`;
  const id = r!.id as string;
  await cardEvent(q, id, 'created', c.actor?.kind ?? 'system', c.actor?.id ?? null, { kind: c.kind, agentId: c.agentId, origin: c.origin, parentCardId: c.parentCardId ?? null });
  publish(TOPIC.card, { id });
  return id;
}

export async function loadCard(q: Q, id: string): Promise<Row | null> {
  const [r] = await q.unsafe(`select ${CARD_COLUMNS} from ${CARD_FROM} where c.id = $1`, [id]);
  return r ?? null;
}

export async function getCardDetail(q: Q, id: string, viewerId?: string): Promise<CardDetail | null> {
  const row = await loadCard(q, id);
  if (!row) return null;
  const events = await q`select * from app.card_event where card_id = ${id} order by id desc limit 200`;
  const children = await q.unsafe(`select ${CARD_COLUMNS} from ${CARD_FROM} where c.parent_card_id = $1 and ($2::uuid is null or app_private.card_visible($2,c)) order by c.created_at`, [id,viewerId ?? null]);
  const runs = await q`select * from app.run where card_id = ${id} order by started_at`;
  let cr = null;
  const crId = row.change_request_id as string | null;
  if (crId) {
    const { loadChangeRequest } = await import('./changes.ts');
    cr = await loadChangeRequest(q, crId, null);
  }
  return {
    card: mapCard(row),
    events: events.reverse().map(mapCardEvent),
    children: children.map(mapCard),
    runs: runs.map(mapRun),
    changeRequest: cr,
  };
}

/** Descend from a card: is every descendant terminal (future-dated queued follow-ups do not count)? */
export async function descendantsSettled(q: Q, cardId: string): Promise<boolean> {
  const [r] = await q`
    with recursive d as (
      select id, status, not_before from app.card where parent_card_id = ${cardId}
      union all
      select c.id, c.status, c.not_before from app.card c join d on c.parent_card_id = d.id
    )
    select count(*)::int as n from d
    where d.status not in ('done','failed','cancelled') and not (d.status = 'queued' and d.not_before is not null and d.not_before > now())`;
  return Number(r!.n) === 0;
}
