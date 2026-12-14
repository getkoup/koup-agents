-- Answer evidence backfill and cutover of queued follow-up cards (Mira intelligence build plan 3.1, 3.4, 6.3).
-- Owner: W2. Additive and idempotent: running it again inserts and cancels nothing new.

-- 1. Evidence for pre-cutover answers, from the persisted run stream. Only
--    parameters survive in run_event, so the digest says so. A tool call counts
--    only when its start and its successful, unambiguous completion pair up by
--    run and toolCallId. Client ids are kept only when they still name a
--    roster client; the context pack rechecks access to them on every run.
insert into app.answer_evidence (run_id, card_id, conversation_id, agent_id, client_id, tool, args, period, digest, created_at)
select r.id, r.card_id, c.conversation_id, r.agent_id,
  -- query_data names its client in an eq filter on client_id.
  (select cr.client_id from app.client_roster cr
    cross join lateral (select coalesce(s.data->'input'->>'client_id', (
        select f->>'value' from jsonb_array_elements(case when jsonb_typeof(s.data->'input'->'filters')='array'
          then s.data->'input'->'filters' else '[]'::jsonb end) f
        where f->>'column'='client_id' and f->>'op'='eq' limit 1)) as id) c
    where c.id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      and cr.client_id=c.id::uuid),
  s.data->>'name',
  case when length((s.data->'input')::text)<=4000 then s.data->'input'
    else jsonb_strip_nulls(jsonb_build_object('name',s.data->'input'->'name','client_id',s.data->'input'->'client_id',
      'from',s.data->'input'->'from','to',s.data->'input'->'to','level',s.data->'input'->'level')) end,
  case when jsonb_typeof(f.data->'reportPeriod')='object' then f.data->'reportPeriod' end,
  '(backfilled: parameters only)', f.created_at
from app.run_event s
join app.run r on r.id=s.run_id
join app.card c on c.id=r.card_id
join lateral (
  select e.data, e.created_at from app.run_event e
  where e.run_id=s.run_id and e.type='tool.completed' and e.seq>s.seq
    and e.data->>'toolCallId'=s.data->>'toolCallId' and e.data->>'name'=s.data->>'name'
  order by e.seq limit 1
) f on true
where s.type='tool.started'
  and s.data->>'name' in ('report','booking_counts','query_data')
  and jsonb_typeof(s.data->'input')='object'
  and f.data->'isError'='false'::jsonb
  and coalesce(f.data->'ambiguous','false'::jsonb)='false'::jsonb
  and not exists (select from app.answer_evidence x where x.run_id=r.id and x.tool=s.data->>'name'
    and x.created_at=f.created_at and x.digest='(backfilled: parameters only)');

-- 2. Queued cards that relied on the removed follow-up and repeat paths can no
--    longer run as their author meant. Cancel them and say so in the chat.
with cancelled as (
  update app.card set status='cancelled', last_error='Cancelled by an update. Please ask again.',
    lease_owner=null, lease_expires_at=null, progress=null, finished_at=now(), updated_at=now()
  where status='queued' and input ?| array['repeatOf','followup','workflow']
  returning id, agent_id, conversation_id, interactive
), events as (
  insert into app.card_event (card_id, type, actor_kind, actor_id, data)
  select id, 'status', 'system', 'migration_0023', jsonb_build_object('to','cancelled','reason','cutover') from cancelled
)
insert into app.message (conversation_id, role, agent_id, card_id, content)
select conversation_id, 'assistant', agent_id, id,
  'This question was waiting when Koup was updated and could not continue. Please ask again.'
from cancelled where conversation_id is not null;
