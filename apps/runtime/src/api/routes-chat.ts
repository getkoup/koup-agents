import { artifactBoard, artifactRequest, pinArtifact, saveArtifact } from '../artifacts.ts';
import { pinnedArtifacts } from '../pinned-artifacts.ts';
import { openWorkspace } from '../workspace.ts';
import { openCreatives } from '../creative.ts';
import { z } from 'zod';
import { checkFrontDoor, userClientIds } from '../access.ts';
import { audit } from '../audit.ts';
import { createCard } from '../cards.ts';
import { answerCoaching, resolveCorrection } from '../coaching.ts';
import { chatTasks, lockConversation, nextMessageTime, removeQueuedQuestion, retryQuestion } from '../chat-tasks.ts';
import { delegatedAnswer } from '../delegation.ts';
import { emitRunEvent } from '../events.ts';
import { db, type Q } from '../db.ts';
import { subscribe, TOPIC } from '../hub.ts';
import { mapConversation, mapMessage } from '../mappers.ts';
import { CONVERSATION_ACCESS_REMOVED } from '@koup-agents/contracts';
import { bad, conflict, forbidden, isUuid, notFound, type Row } from '../util.ts';
import { LiveStream } from './live.ts';
import { json, type Ctx } from './http.ts';
import type { Route } from './router.ts';

async function ownConversation(c: Ctx): Promise<Row> {
  const id = c.params.id!;
  if (!isUuid(id)) throw notFound('No such conversation.');
  const [r] = await db()`select * from app.conversation where id = ${id} and app_private.conversation_visible(${c.user.id},id)`;
  if (r) return r;
  // The person's own conversation that they can no longer see in full: a
  // card in it needs client access they lost. Say so without any of its
  // content. Anyone else's conversation stays "No such conversation.".
  const [own] = await db()`select 1 from app.conversation x join app.app_user u on u.id = x.user_id
    where x.id = ${id} and x.user_id = ${c.user.id} and u.active`;
  if (own) throw forbidden(CONVERSATION_ACCESS_REMOVED);
  throw notFound('No such conversation.');
}

async function assertChatAgent(agentId: string, q: Q = db()): Promise<Row> {
  const [a] = await q`select * from app.agent where id = ${agentId}`;
  if (!a || a.kind !== 'ai' || !a.access_group || !a.enabled) throw bad('That agent cannot take chat messages.');
  return a;
}

const privateResult = (value: unknown) => json(value,200,{'cache-control':'private, no-store'});

export const chatRoutes: Route[] = [
  { method: 'GET', path: '/conversations/:id/coaching/:answer', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    return privateResult(await answerCoaching(db(), c.user.id, conv.id, c.params.answer!));
  } },
  { method: 'GET', path: '/conversations/:id/delegations/:cardId/answer', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const cardId = c.params.cardId!;
    const answer = isUuid(cardId) ? await delegatedAnswer(db(), c.user.id, conv.id, cardId) : null;
    if (!answer) throw notFound('This answer is not available.');
    return privateResult(answer);
  } },
  { method: 'GET', path: '/artifacts/pinned', auth: 'user', async handler(c) {
    if (c.url.searchParams.size) throw bad('The pinned library uses your current account.');
    return privateResult(await pinnedArtifacts(db(),c.user.id));
  } },
  { method: 'GET', path: '/conversations/:id/artifacts', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    return privateResult(await artifactBoard(db(),c.user.id,conv.id,c.url.searchParams.get('messageId')));
  } },
  { method: 'POST', path: '/conversations/:id/artifacts', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const { messageId, pin } = await c.body(z.object({messageId:z.string().uuid(),pin:z.literal(true).optional()}).strict());
    return db().begin(async q => {
      await lockConversation(q,conv.id,c.user.id);
      if (!await saveArtifact(q,c.user.id,conv.id,messageId,true)) throw notFound('This answer cannot be saved.');
      if (pin) await pinArtifact(q,c.user.id,conv.id,messageId,true);
      return privateResult(await artifactBoard(q,c.user.id,conv.id,c.url.searchParams.get('messageId') ?? messageId));
    });
  } },
  { method: 'PATCH', path: '/conversations/:id/artifacts', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const body = await c.body(z.object({artifactId:z.string().uuid(),pinned:z.boolean(),
      messageId:z.string().uuid().optional(),previousMessageId:z.string().uuid().optional()}).strict());
    return db().begin(async q => {
      await lockConversation(q,conv.id,c.user.id);
      await pinArtifact(q,c.user.id,conv.id,body.artifactId,body.pinned,body.messageId,body.previousMessageId);
      return privateResult(await artifactBoard(q,c.user.id,conv.id,c.url.searchParams.get('messageId') ?? body.messageId ?? body.artifactId));
    });
  } },
  { method: 'GET', path: '/conversations/:id/reports/:seq', auth: 'user', handler: openWorkspace },
  { method: 'GET', path: '/conversations/:id/creatives/:seq', auth: 'user', handler: openCreatives },
  { method: 'GET', path: '/conversations', auth: 'user', async handler(c) {
    const limit = Math.min(200, Math.max(1, Number(c.url.searchParams.get('limit') ?? 50) || 50));
    const before = c.url.searchParams.get('before');
    if (before && Number.isNaN(Date.parse(before))) throw bad('before must be an ISO timestamp.');
    const q = db();
    const rows = await q`select * from app.conversation where user_id = ${c.user.id} and archived_at is null and app_private.conversation_visible(${c.user.id},id) ${before ? q`and updated_at < ${before}` : q``} order by updated_at desc limit ${limit}`;
    return { conversations: rows.map(mapConversation) };
  } },

  { method: 'POST', path: '/conversations', auth: 'user', async handler(c) {
    const body = await c.body(z.object({ title: z.string().trim().min(1).max(120).optional(), pinnedAgentId: z.string().nullable().optional() }).strict());
    if (body.pinnedAgentId) await assertChatAgent(body.pinnedAgentId);
    const [r] = await db()`insert into app.conversation (user_id, title, pinned_agent_id) values (${c.user.id}, ${body.title ?? 'New chat'}, ${body.pinnedAgentId ?? null}) returning *`;
    return mapConversation(r!);
  } },

  { method: 'GET', path: '/conversations/:id', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const q = db();
    const msgs = await q`select * from (select * from app.message where conversation_id = ${conv.id} and visibility = 'chat' order by created_at desc, id desc limit 200) m order by created_at asc, id asc`;
    const [seq] = await q`select coalesce(max(seq), 0)::bigint as last from app.run_event where conversation_id = ${conv.id}`;
    const [run] = await q`select r.id from app.run r join app.card k on k.id = r.card_id where k.conversation_id = ${conv.id} and r.status in ('starting','running') order by r.started_at desc limit 1`;
    return { conversation: mapConversation(conv), tasks: await chatTasks(q,conv.id,c.user.id), messages: msgs.map(mapMessage), lastSeq: Number(seq!.last), activeRunId: run?.id ?? null };
  } },

  { method: 'PATCH', path: '/conversations/:id', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const body = await c.body(z.object({ title: z.string().trim().min(1).max(120).optional(), pinnedAgentId: z.string().nullable().optional(), archived: z.boolean().optional() }).strict());
    if (body.pinnedAgentId) await assertChatAgent(body.pinnedAgentId);
    const q = db();
    const [r] = await q`update app.conversation set title = coalesce(${body.title ?? null}, title),
        pinned_agent_id = ${body.pinnedAgentId === undefined ? conv.pinned_agent_id : body.pinnedAgentId},
        archived_at = ${body.archived === undefined ? conv.archived_at : body.archived ? new Date() : null}, updated_at = now() where id = ${conv.id} returning *`;
    return mapConversation(r!);
  } },

  { method: 'GET', path: '/conversations/:id/tasks', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    return { tasks: await chatTasks(db(),conv.id,c.user.id) };
  } },

  { method: 'POST', path: '/conversations/:id/retry', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const body = await c.body(z.object({ cardId:z.string().uuid(), runId:z.string().uuid() }).strict());
    return retryQuestion(conv.id,c.user.id,body.cardId,body.runId);
  } },

  { method: 'POST', path: '/conversations/:id/unqueue', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const body = await c.body(z.object({ cardId:z.string().uuid() }).strict());
    return removeQueuedQuestion(conv.id,c.user.id,body.cardId);
  } },

  { method: 'POST', path: '/conversations/:id/messages', auth: 'user', async handler(c) {
    const conv = await ownConversation(c);
    const body = await c.body(z.object({ content: z.string().min(1).max(8000), correctionOf:z.string().uuid().optional(), artifactSourceId:z.string().uuid().optional(), agentId: z.string().optional(), clientId: z.string().uuid().optional(), repeatFromClientId: z.string().uuid().optional() }).strict());
    return db().begin(async q => {
      const locked = await lockConversation(q,conv.id,c.user.id);
      const [pending] = await q`select count(distinct coalesce(root_card_id,id)) as n from app.card
        where conversation_id=${conv.id} and (interactive or kind='handoff') and (status in ('queued','running')
          or (status='waiting_child' and lease_owner is not null))`;
      if (Number(pending?.n) >= 8) throw conflict('This chat has eight questions in progress. Wait for an answer or remove a queued question.');
      if (locked.pinned_agent_id && body.agentId && locked.pinned_agent_id !== body.agentId) throw bad('This chat is pinned to another agent.');
      // A confirmed switch accompanies any new question, including /artifact.
      // Edits and corrections must stay bound to the selected answer instead.
      const selectedAgent = locked.pinned_agent_id ?? body.agentId;
      const correction = await resolveCorrection(q, c.user.id, conv.id, body, selectedAgent);
      if (body.repeatFromClientId && (correction || body.artifactSourceId)) {
        throw bad('Switch clients separately from editing an answer or artifact.');
      }
      const targetId = selectedAgent ?? correction?.agentId ?? 'mother';
      const target = await assertChatAgent(targetId,q);

      const request = correction ? undefined : await artifactRequest(q,c.user.id,conv.id,body);
      const clientId = body.clientId ?? correction?.clientId ?? (request?.scope?.length === 1 ? request.scope[0] : undefined);
      const [um] = await q`insert into app.message (conversation_id, role, author_user_id, content, created_at)
        values (${conv.id}, 'user', ${c.user.id}, ${body.content}, ${nextMessageTime(q,conv.id)})
        returning *, created_at::text as turn_at`;
      if (locked.title === 'New chat') await q`update app.conversation set title = ${body.content.replace(/\s+/g, ' ').trim().slice(0, 60)}, updated_at = now() where id = ${conv.id}`;
      else await q`update app.conversation set updated_at = now() where id = ${conv.id}`;
      const userMessage = mapMessage(um!);
      await emitRunEvent(q,{ type:'message.created', message:userMessage },{conversationId:conv.id});

      const door = await checkFrontDoor(q, { userId: c.user.id, agentId: targetId, clientId: clientId ?? null, intent: 'ask', via: 'api' });
      if (!door.allowed) {
        const [am] = await q`insert into app.message (conversation_id, role, agent_id, content, created_at)
          values (${conv.id}, 'assistant', ${targetId}, ${door.reply}, ${nextMessageTime(q,conv.id)}) returning *`;
        const assistantMessage = mapMessage(am!);
        await emitRunEvent(q,{type:'message.created', message:assistantMessage},{conversationId:conv.id});
        return Response.json({ userMessage, assistantMessage, cardId: null });
      }
      const clientScope = correction?.scope ?? (request?.scope?.length ? request.scope : clientId ? [clientId] : await userClientIds(q,c.user.id));
      const cardId = await createCard(q, {
        kind: 'question', agentId: target.id, clientId: clientId ?? null, title: body.content.replace(/\s+/g, ' ').trim().slice(0, 100),
        input: { text: request?.artifact.action === 'create' ? request.text : body.content, messageId: um!.id, artifact: request?.artifact,
          ...(correction && {correctionOf:correction.id, correctedQuestionId:correction.questionId}) },
        origin: 'user', actingUserId: c.user.id, clientScope: clientScope.length ? clientScope : null,
        conversationId: conv.id, turnCreatedAt: um!.turn_at, interactive: true, createdByUserId: c.user.id, actor: { kind: 'user', id: c.user.id },
      });
      await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'card_create', targetType: 'card', targetId: cardId, clientId: clientId ?? null, outcome: 'allowed', details: { agentId: targetId } });
      return Response.json({ userMessage, cardId }, { status: 202 });
    });
  } },

  { method: 'POST', path: '/conversations/:id/cancel', auth: 'user', async handler(c, app) {
    const conv = await ownConversation(c);
    const rows = await db()`with current_turn as (
       select coalesce(c.root_card_id,c.id) as root from app.card c
       left join app.card parent on parent.id=c.root_card_id where c.conversation_id=${conv.id}
       and c.acting_user_id=${c.user.id} and (c.interactive or c.kind='handoff') and (c.status in ('queued','running') or (c.status='waiting_child' and c.lease_owner is not null))
       order by coalesce(parent.created_at,c.created_at),coalesce(c.root_card_id,c.id) limit 1
    ) select id from app.card where coalesce(root_card_id,id) in (select root from current_turn)
       and acting_user_id=${c.user.id} and status in ('queued','running','waiting_child','waiting_human')
       and (interactive or (conversation_id=${conv.id} and kind='handoff') or not_before is null or not_before<=now())`;
    for (const r of rows) await app.dispatcher.cancelCard(r.id);
    return { ok: true };
  } },

  { method: 'GET', path: '/conversations/:id/stream', auth: 'user', live: true, async handler(c) {
    const conv = await ownConversation(c);
    const afterRaw = c.req.headers.get('last-event-id') ?? c.url.searchParams.get('after') ?? '0';
    let cursor = /^\d+$/.test(afterRaw) ? Number(afterRaw) : 0;
    return new LiveStream((sink) => {
      let busy = false, again = false, dead = false;
      const drain = async () => {
        if (busy) { again = true; return; }
        busy = true;
        try {
          do {
            again = false;
            const rows = await db()`select seq, type, data from app.run_event where conversation_id = ${conv.id} and seq > ${cursor} and app_private.conversation_visible(${c.user.id},${conv.id}) order by seq limit 500`;
            for (const r of rows) { sink.send(Number(r.seq), r.type, r.data); cursor = Number(r.seq); }
            if (rows.length === 500) again = true;
          } while (again && !dead);
        } catch { /* next poll retries */ } finally { busy = false; }
      };
      const off = subscribe(TOPIC.runEvent, (p) => { if ((p as { conversationId?: string } | null)?.conversationId === conv.id) void drain(); });
      const t = setInterval(() => void drain(), 500);
      void drain();
      return () => { dead = true; off(); clearInterval(t); };
    });
  } },
];
