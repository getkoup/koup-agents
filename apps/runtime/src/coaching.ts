import { separatesDmLeads, type AnswerCoachingContext } from '@koup-agents/contracts';
import { reportReference } from './clarification.ts';
import type { Q } from './db.ts';
import { permittedReports, reportHistory } from './report-events.ts';
import { bad, HttpError, isUuid, matchesClientScope, notFound, type Row } from './util.ts';

const unavailable = () => notFound('This answer is unavailable for correction. Ask a fresh question in this chat.');

// Start at a real root, never at the last sender. A detached or cyclic branch
// cannot be reached from a parentless question. Each edge needs both the
// receiving card's access (including the handoff rule) and the sender's tool.
async function authorizedRoute(q: Q, user: string, chat: string, targets: string[], purpose: 'coaching' | 'dispatch' = 'coaching') {
  const [route] = await q`
    with recursive family as (
      select c.id, c.id as root, c.agent_id, c.status, c.client_scope, m.id as message_id, false as assigned
      from app.card c join app.message m on m.id::text=c.input->>'messageId'
        and m.conversation_id=c.conversation_id and m.author_user_id=c.acting_user_id and m.role='user'
        and m.agent_id is null and m.card_id is null and m.run_id is null
      where c.id in (select coalesce(root_card_id,id) from app.card where id=any(${targets}::uuid[]))
        and c.conversation_id=${chat} and c.acting_user_id=${user}
        and c.root_card_id is null and c.parent_card_id is null
        and c.change_request_id is null and c.daily_run_id is null and c.created_by_user_id=c.acting_user_id
        and c.kind='question' and c.origin='user' and c.interactive
        and (not (c.input ? 'intent') or c.input->>'intent'='ask')
        and not (c.input ?| array['source_card_id','routed_from'])
        -- A routed question shares the user's message. Clearing its parent
        -- pointers and input cannot turn an agent-created card into a root.
        and exists(select from app.card_event e where e.card_id=c.id and e.type='created'
          and e.actor_kind='user' and e.actor_id=c.acting_user_id::text
          and e.data->>'parentCardId' is null and e.data->>'parent_card_id' is null)
        and (c.client_id is null or c.client_scope <@ array[c.client_id])
        and c.status not in ('failed','cancelled') and app_private.card_access_ok(c)
        and app_private.conversation_visible(${user},c.conversation_id)
      union
      select c.id, f.root, c.agent_id, c.status, c.client_scope, f.message_id,
        f.assigned or coalesce(c.input->>'intent','ask')='assign'
      from family f join app.card c on c.parent_card_id=f.id and c.root_card_id=f.root
      where c.conversation_id=${chat} and c.acting_user_id=${user}
        and f.status in ('running','waiting_child','done') and c.status not in ('failed','cancelled')
        and not (c.input ? 'correctionOf')
        and ((c.kind='question' and c.origin='user' and c.interactive and not f.assigned
              and (coalesce(c.input->>'intent','ask')='ask' or (f.id=f.root and c.input->>'intent'='assign'
                and c.input ?& array['source_card_id','routed_from']))
              and c.input->>'messageId'=f.message_id::text
              and (not (c.input ? 'source_card_id') or c.input->>'source_card_id'=f.id::text)
              and (not (c.input ? 'routed_from') or c.input->>'routed_from'=f.agent_id))
          or (c.kind='handoff' and c.origin='handoff' and not c.interactive and c.client_id is not null
              and coalesce(c.input->>'intent','ask')='ask'))
        and (f.client_scope is null or c.client_scope <@ f.client_scope)
        and (c.client_id is null or c.client_scope <@ array[c.client_id])
        and app_private.card_access_ok(c)
        and app_private.tool_allowed(${user},f.agent_id,case when c.kind='question' then 'ask_specialist' else 'handoff' end)
    )
    select root.id, root.input, root.client_id, root.client_scope, d.parent_card_id, d.agent_id, d.kind,
      d.client_scope as recipient_scope, coalesce(d.input->>'intent','ask') as recipient_intent, f.assigned
    from family f join app.card root on root.id=f.root join app.card d on d.id=f.id
    where f.id=any(${targets}::uuid[])
      and (not f.assigned or (${purpose === 'dispatch'} and not (root.input ? 'correctionOf')))
    limit 1`;
  return route;
}

// Resolve the delivered answer, including routed answers, without trusting a
// client, question, agent or report reference from the browser.
export async function coachingSource(q: Q, user: string, chat: string, id: string, recipient?: string) {
  if (!isUuid(id)) throw unavailable();
  const [row] = await q<{
    agent_id: string; client_id: string | null; client_scope: string[] | null;
    card_id: string; run_id: string; question: string; question_id: string; report_count: number; queried: boolean;
    succeeded: number;
  }[]>`
    select c.id as card_id, root.agent_id, coalesce(c.client_id, root.client_id) as client_id,
      coalesce(c.client_scope, root.client_scope) as client_scope, r.id as run_id,
      left(question.content,8000) as question, question.id as question_id,
      exists(select from app.run_event e where e.run_id=r.id and e.type='tool.started'
        and e.data->>'name'='query_data') as queried,
      (select count(*)::int from app.run_event e where e.run_id=r.id and e.conversation_id=m.conversation_id
       and e.type='tool.started' and e.data->>'name' in ('report','booking_counts')) as report_count,
      (select count(*)::int from app.run_event e where e.run_id=r.id and e.conversation_id=m.conversation_id
       and e.type='tool.completed' and e.data->>'name' in ('report','booking_counts')
       and e.data->>'isError'='false') as succeeded
    from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id and r.agent_id=m.agent_id
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=m.conversation_id
    join app.card root on root.id=coalesce(c.root_card_id,c.id) and root.conversation_id=c.conversation_id
    join app.message question on question.conversation_id=root.conversation_id
      and question.id::text=coalesce(root.input->>'correctedQuestionId',root.input->>'messageId')
      and question.role='user' and question.author_user_id=root.acting_user_id and question.created_at<m.created_at
    where m.id=${id} and m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat' and r.status='succeeded'
      and c.acting_user_id=${user} and root.acting_user_id=c.acting_user_id
      and root.origin='user' and root.kind='question' and root.interactive and c.kind in ('question','handoff')
      and c.status not in ('failed','cancelled') and root.status not in ('failed','cancelled')
      and coalesce(c.input->>'intent','ask')='ask' and coalesce(root.input->>'intent','ask')='ask'
      and (root.client_id is null or c.client_id is null or root.client_id=c.client_id)
      and app_private.conversation_visible(${user},m.conversation_id)
      and app_private.card_access_ok(c) and app_private.card_access_ok(root)
      and app_private.artifact_tools_allowed(c,r.id)
      and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')`;
  if (!row || row.report_count > 20 || !await authorizedRoute(q,user,chat,[row.card_id])) throw unavailable();
  const target = recipient ?? row.agent_id;
  if (row.queried) {
    // The author's own grant is rechecked by artifact_tools_allowed. Another
    // coordinator recipient obtains the figures by asking a specialist.
    const [grant] = await q`select app_private.tool_allowed(${user},${target},
      ${target === 'mother' && row.agent_id !== 'mother' ? 'ask_specialist' : 'query_data'}) as allowed`;
    if (!grant?.allowed) throw unavailable();
  }
  // Every read this answer rests on must still reach the recipient, whichever
  // agent made it: the same evidence check as the conversation history.
  const [evidence] = await q<{count:number; denied:boolean; clients:string[]}[]>`
    select count(*) filter (where a.tool in ('report','booking_counts'))::int as count,
      coalesce(bool_or(not app_private.evidence_allowed(${user},${target},a.agent_id,a.tool,a.client_id,a.args,a.created_at)
        or not exists(select from app.user_client_access u where u.user_id=${user} and u.client_id=a.client_id)
          and a.client_id is not null),false) as denied,
      coalesce(array_agg(distinct a.client_id::text) filter (where a.client_id is not null),'{}') as clients
    from app.answer_evidence a where a.run_id=${row.run_id}`;
  if (evidence?.denied) throw unavailable();
  const history = row.report_count ? await reportHistory(q, user, chat, {runs:[row.run_id]}) : [];
  // A failed call carries no figures. A successful read that cannot become a
  // reference (a pinned calculation, for example) is allowed only when its
  // evidence was recorded and passed the check above.
  if (history.length !== row.succeeded && (history.length > row.succeeded || (evidence?.count ?? 0) < row.succeeded)) {
    throw unavailable();
  }
  // A selected answer must be reproducible in full by the current recipient,
  // including after a queued correction is routed to a different specialist.
  const allowed = await permittedReports(q, user, chat, history.map(r => r.seq), target);
  const reports = history.map(r => {
    const reference = reportReference(r);
    if (!reference || allowed.get(r.seq) !== row.run_id) throw unavailable();
    return reference;
  });
  const clients = [...new Set([...reports.map(r => r.client_id), ...evidence?.clients ?? []])];
  if (clients.some(id => (row.client_id && id !== row.client_id) ||
      (row.client_scope && !row.client_scope.includes(id)))) throw unavailable();
  const clientId = row.client_id ?? (clients.length === 1 ? clients[0]! : null);
  return {
    clientId, agentId:row.agent_id, scope:clientId ? [clientId] : clients.length ? clients : row.client_scope,
    questionId:row.question_id, question:row.question,
    reports,
  };
}

// The selected answer's coaching context. A lesson is offered only for the
// verified, successfully delivered reply to this person's own correction.
export async function answerCoaching(q: Q, user: string, chat: string, id: string): Promise<AnswerCoachingContext> {
  const { clientId } = await coachingSource(q, user, chat, id);
  const lesson = await correctionLesson(q, user, chat, id);
  return lesson ? { clientId, lesson } : { clientId };
}

// Eligibility comes only from stored rows and current grants, never from
// model text. The returned correction is the user's exact correction message.
async function correctionLesson(q: Q, user: string, chat: string, id: string): Promise<AnswerCoachingContext['lesson']> {
  const [row] = await q<{
    recipient: string; responder: string; client_id: string | null; client_scope: string[] | null;
    source_id: string; question_id: string; correction: string;
  }[]>`
    select root.agent_id as recipient, c.agent_id as responder, root.client_id, root.client_scope,
      root.input->>'correctionOf' as source_id, root.input->>'correctedQuestionId' as question_id,
      correction.content as correction
    from app.message m
    join app.run r on r.id=m.run_id and r.card_id=m.card_id and r.agent_id=m.agent_id and r.status='succeeded'
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=m.conversation_id
    join app.card root on root.id=coalesce(c.root_card_id,c.id) and root.conversation_id=c.conversation_id
    join app.message correction on correction.id::text=root.input->>'messageId'
      and correction.conversation_id=root.conversation_id and correction.role='user'
      and correction.author_user_id=${user} and correction.agent_id is null
      and correction.card_id is null and correction.run_id is null and correction.created_at<m.created_at
    join app.message source on source.id::text=root.input->>'correctionOf'
      and source.conversation_id=root.conversation_id and source.role='assistant' and source.visibility='chat'
      and source.run_id is not null and source.created_at<correction.created_at
    join app.card original on original.id=source.card_id and original.status='done'
    join app.card original_root on original_root.id=coalesce(original.root_card_id,original.id)
    join app.message question on question.id::text=root.input->>'correctedQuestionId'
      and question.conversation_id=root.conversation_id and question.role='user'
      and question.author_user_id=${user} and question.created_at<source.created_at
    where m.id=${id} and m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat'
      and c.acting_user_id=${user} and root.acting_user_id=${user} and root.created_by_user_id=${user}
      and root.parent_card_id is null and root.root_card_id is null
      and c.status='done' and root.status in ('waiting_child','done')
      and jsonb_typeof(root.input->'correctionOf')='string'
      and jsonb_typeof(root.input->'correctedQuestionId')='string'
      and root.input->>'text'=correction.content
      and length(correction.content)<=1000 and btrim(correction.content)<>''
      and not (root.input ?| array['artifact','repeatOf','source_card_id','routed_from'])
      and not (c.input ?| array['artifact','repeatOf'])
      and not (original.input ? 'artifact' or original_root.input ? 'artifact')
      and ((root.client_scope is null and c.client_scope is null)
        or (c.client_scope @> root.client_scope and c.client_scope <@ root.client_scope))
      and app_private.conversation_visible(${user},m.conversation_id)
      -- The reply is the final delivery of a settled correction turn.
      and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')
      and not exists(select from app.run later where later.card_id=c.id
        and (later.started_at,later.id)>(r.started_at,r.id))
      and not exists(select from app.card f where coalesce(f.root_card_id,f.id)=root.id
        and (f.status in ('queued','running','waiting_human','failed','cancelled')
          or (f.status='waiting_child' and f.lease_owner is not null)))
      and not exists(select from app.message later join app.card f on f.id=later.card_id
        where later.conversation_id=m.conversation_id and later.role='assistant' and later.visibility='chat'
          and coalesce(f.root_card_id,f.id)=root.id and (later.created_at,later.id)>(m.created_at,m.id)
          and not exists(select from app.run_event e where e.run_id=later.run_id and e.type='route'))`;
  if (!row || !isUuid(row.source_id) || !isUuid(row.question_id)) return;
  // The corrected answer must still be the genuine source for the current
  // recipient, with the same question, client and exact scope as at send time.
  let source: Awaited<ReturnType<typeof coachingSource>>;
  try {
    source = await coachingSource(q, user, chat, row.source_id, row.recipient);
    // Routing permission alone does not authorize the agent who revised the
    // answer to reuse the original evidence, even if it made no new reads.
    if (row.responder !== row.recipient) await coachingSource(q, user, chat, row.source_id, row.responder);
  } catch (error) {
    if (error instanceof HttpError && error.code === 'not_found') return;
    throw error;
  }
  if (source.questionId !== row.question_id || source.clientId !== row.client_id ||
      !matchesClientScope({client_id:row.client_id,client_scope:row.client_scope}, source.scope)) return;
  // Only the user's own words. A reusable change the agent suggests is a
  // propose_learning proposal for an Owner (learning.ts), not model text here.
  return { correction:row.correction };
}

export async function resolveCorrection(q: Q, user: string, chat: string, body: {
  content: string; correctionOf?: string; artifactSourceId?: string; clientId?: string;
}, recipient?: string) {
  let id = body.correctionOf;
  if (!id && !separatesDmLeads(body.content)) return;
  if (body.artifactSourceId || !body.content.trim() || body.content.length > 1000) throw bad('Use a correction of 1 to 1,000 characters.');
  if (!id) {
    const [last] = await q`select m.id,coalesce(c.root_card_id,c.id) as root,
        exists(select from app.run_event e where e.run_id=m.run_id and e.type='route') as routed
      from app.message m left join app.card c on c.id=m.card_id
      where m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat'
      order by m.created_at desc,m.id desc limit 1`;
    id = last?.id;
    // Parent and specialist can finish in either order. Never skip a refusal
    // or fall back to an unrelated turn when this route has no answer yet.
    if (last?.routed) {
      const [reply] = await q`select m.id from app.message m join app.card c on c.id=m.card_id
        where m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat' and c.root_card_id=${last.root}
          and not exists(select from app.run_event e where e.run_id=m.run_id and e.type='route')
        order by m.created_at desc,m.id desc limit 1`;
      if (!reply) throw unavailable();
      id = reply.id;
    }
  }
  // An opening preference has no prior answer to revise. Keep it in this
  // chat only, with the same scope as a regular first message.
  if (!id) return { id:null };
  const source = await coachingSource(q, user, chat, id, recipient);
  if (body.clientId && body.clientId !== source.clientId) {
    throw bad('The answer has a different client scope. Return to its scope before correcting it.');
  }
  return { id, agentId:source.agentId, clientId:source.clientId, scope:source.scope, questionId:source.questionId };
}

async function revisionFor(q: Q, card: Row, id: string) {
  const source = await coachingSource(q, card.acting_user_id, card.conversation_id, id, card.agent_id);
  if (!matchesClientScope(card, source.scope)) throw unavailable();
  return { question:source.question, reports:source.reports };
}

type Coaching = { correctionId: string; preference: string; revise?: Awaited<ReturnType<typeof revisionFor>> };

// Route the current correction with the question. Only completed corrections
// for exactly this conversation and scope may carry forward to later turns.
export async function chatCoaching(q: Q, card: Row): Promise<Coaching | undefined> {
  const question = card.interactive && card.kind === 'question' && card.origin === 'user';
  const handoff = !card.interactive && card.kind === 'handoff' && card.origin === 'handoff';
  if ((!question && !handoff) || !card.conversation_id) return;
  if (!card.parent_card_id && (card.input?.source_card_id !== undefined || card.input?.routed_from !== undefined ||
      card.change_request_id || card.daily_run_id)) throw unavailable();
  // Resolve the current turn before looking for a historical preference. An
  // incompatible route must fail, never fall back to an older correction.
  let current = card;
  const intent = card.input?.intent ?? 'ask';
  const directAsk = question && !card.parent_card_id && !card.root_card_id && card.input?.correctionOf === undefined && intent === 'ask';
  if (!directAsk) {
    const root = await authorizedRoute(q,card.acting_user_id,card.conversation_id,[card.id],'dispatch');
    if (!root || root.id !== (card.root_card_id ?? card.id) || root.parent_card_id !== card.parent_card_id ||
        root.agent_id !== card.agent_id || root.kind !== card.kind || root.recipient_intent !== intent ||
        !matchesClientScope(card,root.recipient_scope) ||
        card.input?.correctionOf !== (card.parent_card_id ? undefined : root.input.correctionOf)) throw unavailable();
    // Only the assigning question records the intent. Its handoffs also
    // run without coaching, even when the chat has an earlier preference.
    if (root.assigned) return;
    current = root;
  }
  const id = current.input?.correctionOf;
  // A chat handoff can revise the current answer, never inherit preferences.
  if (handoff && id == null) return;
  if (id !== undefined) {
    if ((id !== null && !isUuid(id)) ||
        !matchesClientScope(current,card.client_scope) || !matchesClientScope(card,current.client_scope)) throw unavailable();
    return { correctionId:current.id, preference:current.input.text, revise:id ? await revisionFor(q, card, id) : undefined };
  }
  // An explicit client must represent the entire captured set on each card.
  if (!matchesClientScope(card,card.client_scope)) return;
  const [prior] = await q<{ id: string; correction: string; delivered: string[]; answer: string | null; source: string | null }[]>`
    select c.id, left(c.input->>'text',1000) as correction, replies.delivered,
      c.input->>'correctionOf' as answer, source.card_id as source
    from app.card c
    join app.card root on root.id=${card.root_card_id ?? card.id} and root.acting_user_id=c.acting_user_id
      and root.conversation_id=c.conversation_id and root.parent_card_id is null and root.root_card_id is null
    left join app.message source on source.id::text=c.input->>'correctionOf' and source.conversation_id=c.conversation_id
      and source.role='assistant' and source.visibility='chat'
    join lateral (
      select array_agg(d.id) as delivered from app.card d
      join app.run r on r.card_id=d.id and r.agent_id=d.agent_id and r.status='succeeded'
      join app.message m on m.run_id=r.id and m.card_id=d.id and m.conversation_id=d.conversation_id
        and m.agent_id=r.agent_id and m.role='assistant' and m.visibility='chat'
      where (d.id=c.id or d.root_card_id=c.id) and d.acting_user_id=c.acting_user_id
        and d.conversation_id=c.conversation_id and d.status='done' and app_private.card_access_ok(d)
        and (d.client_id is null or d.client_scope <@ array[d.client_id])
        and ((d.client_scope is null and c.client_scope is null)
          or (d.client_scope @> c.client_scope and d.client_scope <@ c.client_scope))
        and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')
    ) replies on replies.delivered is not null
    where c.conversation_id=${card.conversation_id} and c.acting_user_id=${card.acting_user_id}
      and c.kind='question' and c.origin='user' and c.interactive and c.parent_card_id is null and c.root_card_id is null
      and c.input ? 'correctionOf' and c.created_at<root.created_at and c.status in ('waiting_child','done')
      and (c.client_id is null or c.client_scope <@ array[c.client_id])
      and ((c.client_scope is null and ${card.client_scope ?? null}::uuid[] is null)
        or (c.client_scope @> ${card.client_scope ?? null}::uuid[] and c.client_scope <@ ${card.client_scope ?? null}::uuid[]))
      and app_private.conversation_visible(c.acting_user_id,c.conversation_id) and app_private.card_access_ok(c)
    order by c.created_at desc,c.id desc limit 1`;
  if (!prior) return;
  // An ordinary question skipped revision dispatch. Verify its own root
  // before it can inherit a preference, even if routing fields were stripped.
  if (directAsk && (await authorizedRoute(q,card.acting_user_id,card.conversation_id,[card.id]))?.id !== card.id) return;
  // Preferences carry no data, but neither the delivered correction nor the
  // answer it corrected may cross a transfer that is no longer allowed.
  const route = await authorizedRoute(q,card.acting_user_id,card.conversation_id,prior.delivered);
  if (route?.id !== prior.id || (prior.answer && (!prior.source ||
      !await authorizedRoute(q,card.acting_user_id,card.conversation_id,[prior.source])))) return;
  return { correctionId:prior.id, preference:prior.correction };
}
