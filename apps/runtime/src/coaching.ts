import { separatesDmLeads } from '@koup-agents/contracts';
import { reportReference } from './clarification.ts';
import type { Q } from './db.ts';
import { permittedReports, reportHistory } from './report-events.ts';
import { bad, isUuid, matchesClientScope, notFound, type Row } from './util.ts';

const unavailable = () => notFound('This answer is unavailable for correction. Ask a fresh question in this chat.');

// Resolve the delivered answer, including routed answers, without trusting a
// client, question, agent or report reference from the browser.
export async function coachingSource(q: Q, user: string, chat: string, id: string, recipient?: string) {
  if (!isUuid(id)) throw unavailable();
  const [row] = await q<{
    agent_id: string; client_id: string | null; client_scope: string[] | null;
    run_id: string; question: string; question_id: string; report_count: number; queried: boolean;
  }[]>`
    select root.agent_id, coalesce(c.client_id, root.client_id) as client_id,
      coalesce(c.client_scope, root.client_scope) as client_scope, r.id as run_id,
      left(question.content,8000) as question, question.id as question_id,
      exists(select from app.run_event e where e.run_id=r.id and e.type='tool.started'
        and e.data->>'name'='query_data') as queried,
      (select count(*)::int from app.run_event e where e.run_id=r.id and e.conversation_id=m.conversation_id
       and e.type='tool.started' and e.data->>'name' in ('report','booking_counts')) as report_count
    from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id and r.agent_id=m.agent_id
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=m.conversation_id
    join app.card root on root.id=coalesce(c.root_card_id,c.id) and root.conversation_id=c.conversation_id
    join app.message question on question.conversation_id=root.conversation_id
      and question.id::text=coalesce(root.input->>'correctedQuestionId',root.input->>'messageId')
      and question.role='user' and question.author_user_id=root.acting_user_id and question.created_at<m.created_at
    where m.id=${id} and m.conversation_id=${chat} and m.role='assistant' and r.status='succeeded'
      and c.acting_user_id=${user} and root.acting_user_id=c.acting_user_id
      and root.origin='user' and root.kind='question' and root.interactive and c.kind in ('question','handoff')
      and c.status not in ('failed','cancelled') and root.status not in ('failed','cancelled')
      and coalesce(c.input->>'intent','ask')='ask' and coalesce(root.input->>'intent','ask')='ask'
      and (root.client_id is null or c.client_id is null or root.client_id=c.client_id)
      and app_private.conversation_visible(${user},m.conversation_id)
      and app_private.card_access_ok(c) and app_private.card_access_ok(root)
      and app_private.artifact_tools_allowed(c,r.id)
      and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')`;
  if (!row || row.report_count > 20) throw unavailable();
  const target = recipient ?? row.agent_id;
  if (row.queried) {
    const [grant] = await q`select app_private.tool_allowed(${user},${target},
      ${target === 'mother' ? 'route_to_agent' : 'query_data'}) as allowed`;
    if (!grant?.allowed) throw unavailable();
  }
  const history = row.report_count ? await reportHistory(q, user, chat, {runs:[row.run_id]}) : [];
  if (history.length !== row.report_count) throw unavailable();
  // A selected answer must be reproducible in full by the current recipient,
  // including after a queued correction is routed to a different specialist.
  const allowed = await permittedReports(q, user, chat, history.map(r => r.seq), target);
  const reports = history.map(r => {
    const reference = reportReference(r);
    if (!reference || allowed.get(r.seq) !== row.run_id) throw unavailable();
    return reference;
  });
  const clients = [...new Set(reports.map(r => r.client_id))];
  if (clients.some(id => (row.client_id && id !== row.client_id) ||
      (row.client_scope && !row.client_scope.includes(id)))) throw unavailable();
  const clientId = row.client_id ?? (clients.length === 1 ? clients[0]! : null);
  return {
    clientId, agentId:row.agent_id, scope:clientId ? [clientId] : clients.length ? clients : row.client_scope,
    questionId:row.question_id, question:row.question,
    reports,
  };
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
      where m.conversation_id=${chat} and m.role='assistant'
      order by m.created_at desc,m.id desc limit 1`;
    id = last?.id;
    // Parent and specialist can finish in either order. Never skip a refusal
    // or fall back to an unrelated turn when this route has no answer yet.
    if (last?.routed) {
      const [reply] = await q`select m.id from app.message m join app.card c on c.id=m.card_id
        where m.conversation_id=${chat} and m.role='assistant' and c.root_card_id=${last.root}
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
  const handoff = !card.interactive && card.kind === 'handoff' && card.origin === 'handoff' && !!card.parent_card_id;
  if ((!question && !handoff) || !card.conversation_id || card.input?.intent === 'assign') return;
  // Resolve the current turn before looking for a historical preference. An
  // incompatible route must fail, never fall back to an older correction.
  let current = card;
  if (card.parent_card_id) {
    const [root] = await q`select c.id,c.input,c.client_id,c.client_scope,
        c.status in ('running','waiting_child','done') and app_private.card_access_ok(c)
        and app_private.conversation_visible(c.acting_user_id,c.conversation_id)
        and p.status not in ('failed','cancelled') and coalesce(p.input->>'intent','ask')='ask'
        and d.status not in ('failed','cancelled') and app_private.card_access_ok(p) and app_private.card_access_ok(d)
        and app_private.tool_allowed(c.acting_user_id,p.agent_id,${handoff ? 'handoff' : 'route_to_agent'}) as allowed
      from app.card c join app.card p on p.id=${card.parent_card_id}
        and coalesce(p.root_card_id,p.id)=c.id and p.acting_user_id=c.acting_user_id and p.conversation_id=c.conversation_id
      join app.card d on d.id=${card.id} and d.parent_card_id=p.id and d.root_card_id=c.id
        and d.acting_user_id=c.acting_user_id and d.conversation_id=c.conversation_id and d.agent_id=${card.agent_id}
      where c.id=${card.root_card_id} and c.conversation_id=${card.conversation_id}
        and c.acting_user_id=${card.acting_user_id} and c.kind='question' and c.origin='user'
        and c.interactive and c.parent_card_id is null`;
    if (!root) throw unavailable();
    current = root;
  }
  const id = current.input?.correctionOf;
  // A chat handoff can revise the current answer, never inherit preferences.
  if (handoff && id == null) return;
  if (id !== undefined) {
    if ((id !== null && !isUuid(id)) || (card.parent_card_id && !current.allowed) ||
        !matchesClientScope(current,card.client_scope) || !matchesClientScope(card,current.client_scope)) throw unavailable();
    return { correctionId:current.id, preference:current.input.text, revise:id ? await revisionFor(q, card, id) : undefined };
  }
  // An explicit client must represent the entire captured set on each card.
  if (!matchesClientScope(card,card.client_scope)) return;
  const [prior] = await q<{ id: string; correction: string }[]>`
    select c.id, left(c.input->>'text',1000) as correction
    from app.card c
    join app.card root on root.id=${card.root_card_id ?? card.id} and root.acting_user_id=c.acting_user_id
      and root.conversation_id=c.conversation_id
    where c.conversation_id=${card.conversation_id} and c.acting_user_id=${card.acting_user_id}
      and c.kind='question' and c.origin='user' and c.interactive and c.parent_card_id is null
      and c.input ? 'correctionOf' and c.created_at<root.created_at
      and c.status in ('waiting_child','done') and exists (
          select from app.card d join app.run r on r.card_id=d.id and r.agent_id=d.agent_id and r.status='succeeded'
          join app.message m on m.run_id=r.id and m.card_id=d.id and m.conversation_id=d.conversation_id
            and m.agent_id=r.agent_id and m.role='assistant'
          where (d.id=c.id or d.root_card_id=c.id) and d.acting_user_id=c.acting_user_id
            and d.conversation_id=c.conversation_id and d.status='done' and app_private.card_access_ok(d)
            and (d.client_id is null or d.client_scope <@ array[d.client_id])
            and ((d.client_scope is null and c.client_scope is null)
              or (d.client_scope @> c.client_scope and d.client_scope <@ c.client_scope))
            and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')
        )
      and (c.client_id is null or c.client_scope <@ array[c.client_id])
      and ((c.client_scope is null and ${card.client_scope ?? null}::uuid[] is null)
        or (c.client_scope @> ${card.client_scope ?? null}::uuid[] and c.client_scope <@ ${card.client_scope ?? null}::uuid[]))
      and app_private.conversation_visible(c.acting_user_id,c.conversation_id) and app_private.card_access_ok(c)
    order by c.created_at desc,c.id desc limit 1`;
  if (!prior) return;
  return { correctionId:prior.id, preference:prior.correction };
}
