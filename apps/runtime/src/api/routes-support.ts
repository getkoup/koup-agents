import type { SupportChats, SupportPreview, SupportRead, SupportTranscript } from '@koup-agents/contracts';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { db, type Q } from '../db.ts';
import { conflict, forbidden, isUuid, isoReq, notFound } from '../util.ts';
import { sessionCookie, signSession, type Ctx } from './http.ts';
import type { Route } from './router.ts';

function preview(c: Ctx) {
  if (!c.viewer?.canKillSwitch || !c.previewId) throw forbidden();
  return { owner: c.viewer.id, user: c.user.id, id: c.previewId };
}
type Preview = ReturnType<typeof preview>;

async function chatEnded(q: Q, p: Preview, chat: string, reason: string) {
  await audit(q, { actorKind: 'user', actorUserId: p.owner, action: 'support_chat_end', targetType: 'conversation',
    targetId: chat, outcome: 'allowed', details: { userId: p.user, reason } });
}

async function removePreview(q: Q, owner: string, id: string | null) {
  const [old] = await q`delete from app.support_preview where owner_id=${owner} and (${id}::uuid is null or id=${id})
    returning id, user_id, conversation_id`;
  if (!old) {
    if (id) throw forbidden('Preview has ended.');
    return;
  }
  if (old.conversation_id) await chatEnded(q, { owner, user: old.user_id, id: old.id }, old.conversation_id, 'preview ended');
  await audit(q, { actorKind: 'user', actorUserId: owner, action: 'view_as_end', targetType: 'user', targetId: old.user_id, outcome: 'allowed' });
}

export async function endPreview(c: Ctx) {
  const p = preview(c);
  await db().begin(q => removePreview(q, p.owner, p.id));
}

// Never use an Owner's own client or specialist grants to widen the teammate's
// visible history. Read the messages and their authorization in one SQL snapshot.
// The chooser and status checks use the same predicate with the text query off.
async function eligibleChats(q: Q, user: string, chat: string | null, snapshot = false) {
  return q`select c.id, c.updated_at, case when ${snapshot} and c.id=${chat} then (
      select json_agg(m order by m.created_at, m.id) from (
        select id, role, content, created_at from app.message
        where conversation_id=c.id and role in ('user','assistant') and visibility='chat'
        order by created_at desc, id desc limit 200
      ) m
    ) end as messages
    from app.conversation c where c.user_id=${user} and c.archived_at is null and (${chat}::uuid is null or c.id=${chat})
      and (c.pinned_agent_id is null or app_private.agent_level(${user}, c.pinned_agent_id)>0)
      and app_private.conversation_visible(${user}, c.id)
    order by c.updated_at desc, c.id desc limit 100`;
}

async function closeChat(q: Q, p: Preview, chat: string, reason: string) {
  await q`update app.support_preview set conversation_id=null, read_id=null, expires_at=null where id=${p.id}`;
  await chatEnded(q, p, chat, reason);
}

// Serialize reads and exits, including a preview replacement in another tab.
// A stale or revoked read cannot block a fresh audited action or become valid again.
async function currentRead(q: Q, p: Preview) {
  const [row] = await q`select s.read_id, s.conversation_id, s.expires_at, s.expires_at > clock_timestamp() as fresh
    from app.support_preview s join app.app_user o on o.id=s.owner_id join app.app_user u on u.id=s.user_id
    where s.id=${p.id} and s.owner_id=${p.owner} and s.user_id=${p.user}
      and o.active and o.can_kill_switch and o.role<>'system'
      and u.active and not u.can_kill_switch and u.role not in ('system','owner')
    for share of o,u for update of s`;
  if (!row) throw forbidden('Preview has ended.');
  if (!row.read_id) return null;
  if (!row.fresh || !(await eligibleChats(q, p.user, row.conversation_id)).length) {
    await closeChat(q, p, row.conversation_id, row.fresh ? 'access changed' : 'expired');
    return null;
  }
  const read: SupportRead = { id: row.read_id, expiresAt: isoReq(row.expires_at) };
  return { read, chat: String(row.conversation_id) };
}

async function permissions(c: Ctx): Promise<SupportPreview> {
  const p = preview(c);
  const q = db();
  const clients = await q`select r.name from app.client_roster r join app.user_client_access a on a.client_id=r.client_id
    where a.user_id=${p.user} order by r.ordinal`;
  const specialists = await q`select case when id='mother' then (select persona_name from app.app_user where id=${p.user})
      else name end as name, enabled, app_private.agent_level(${p.user}, id) as level,
    app_private.tool_allowed(${p.user}, id, 'report') as reports,
    app_private.tool_allowed(${p.user}, id, 'booking_counts') as bookings, app_private.tool_allowed(${p.user}, id, 'query_data') as queries
    from app.agent where access_group is not null order by sort, name limit 100`;
  const [counts] = await q`select app_private.tool_allowed(${p.user}, 'client_liaison', 'read_client_group') as groups,
    count(*) filter (where status='running')::int as running,
    count(*) filter (where status<>'running')::int as waiting from app.card c
    where acting_user_id=${p.user} and status in ('running','queued','waiting_child','waiting_human')
      and app_private.card_visible(${p.user},c)
      and (conversation_id is null or app_private.conversation_visible(${p.user},conversation_id))`;
  const active = await q.begin(tx => currentRead(tx, p));
  return {
    previewId: p.id, user: c.user, canReadGroups: counts!.groups,
    clients: clients.map(r => r.name),
    specialists: specialists.map(r => ({ name: r.name, level: r.level, enabled: r.enabled, reports: r.reports, bookings: r.bookings, queries: r.queries })),
    activity: { running: Number(counts!.running), waiting: Number(counts!.waiting) },
    read: active?.read ?? null,
  };
}

const previewBody = z.object({ previewId: z.string().uuid() }).strict();

async function readChat(c: Ctx): Promise<SupportTranscript> {
  const p = preview(c);
  const { previewId, conversationId } = await c.body(previewBody.extend({ conversationId: z.string().uuid() }));
  if (previewId !== p.id) throw forbidden('Preview has changed.');
  const result = await db().begin(async q => {
    const active = await currentRead(q, p);
    const [chat] = active ? [] : await eligibleChats(q, p.user, conversationId, true);
    await audit(q, { actorKind: 'user', actorUserId: p.owner, action: 'support_chat_read', targetType: 'conversation',
      targetId: conversationId, outcome: chat ? 'allowed' : 'denied', details: { userId: p.user } });
    if (!chat) return active ? 'busy' : 'unavailable';

    // Only this explicit POST can return text. No token, URL or later poll can
    // replay the snapshot, read subsequent messages, or unlock other routes.
    const rows: { role: 'user' | 'assistant'; content: string; created_at: string }[] = chat.messages ?? [];
    const [read] = await q`update app.support_preview set conversation_id=${conversationId}, read_id=gen_random_uuid(),
      expires_at=clock_timestamp()+interval '5 minutes' where id=${p.id} returning read_id, expires_at`;
    return { id: String(read!.read_id), expiresAt: isoReq(read!.expires_at),
      messages: rows.map(m => ({ role: m.role, content: m.content, createdAt: isoReq(m.created_at) })) };
  });
  if (result === 'busy') throw conflict('Close the open chat before reading another.');
  if (result === 'unavailable') throw notFound('Chat unavailable.');
  return result;
}

export const supportRoutes: Route[] = [
  { method: 'POST', path: '/view-as', auth: 'owner', async handler(c) {
    const { userId } = await c.body(z.object({ userId: z.string().uuid() }).strict());
    const id = await db().begin(async q => {
      const [owner] = await q`select id from app.app_user where id=${c.user.id} and active and can_kill_switch and role<>'system' for update`;
      if (!owner) throw forbidden();
      const [target] = await q`select id from app.app_user where id=${userId} and active and not can_kill_switch and role not in ('system','owner') for share`;
      if (!target) throw notFound('Choose an active teammate.');
      await removePreview(q, c.user.id, null);
      const [row] = await q`insert into app.support_preview(owner_id,user_id) values (${c.user.id},${userId}) returning id`;
      await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'view_as_start', targetType: 'user', targetId: userId, outcome: 'allowed' });
      return String(row!.id);
    });
    c.setCookie = sessionCookie(signSession(c.cfg.sessionSecret, [c.user.id, userId, id].join(':')));
    return { ok: true };
  } },
  { method: 'DELETE', path: '/view-as', auth: 'preview', async handler(c) {
    const { previewId } = await c.body(previewBody);
    if (previewId !== c.previewId) throw forbidden('Preview has changed.');
    await endPreview(c);
    c.setCookie = sessionCookie(signSession(c.cfg.sessionSecret, preview(c).owner));
    return { ok: true };
  } },
  { method: 'GET', path: '/view-as', auth: 'preview', handler: permissions },
  { method: 'GET', path: '/view-as/chats', auth: 'preview', async handler(c): Promise<SupportChats> {
    const p = preview(c);
    const rows = await eligibleChats(db(), p.user, null);
    return { previewId: p.id, chats: rows.map(r => ({ id: r.id, updatedAt: isoReq(r.updated_at) })) };
  } },
  { method: 'POST', path: '/view-as/chat', auth: 'preview', handler: readChat },
  { method: 'DELETE', path: '/view-as/chat/:id', auth: 'preview', async handler(c) {
    const p = preview(c);
    const id = c.params.id;
    if (!isUuid(id)) throw notFound();
    await db().begin(async q => {
      const active = await currentRead(q, p);
      if (active && active.read.id !== id) throw conflict('This chat is already closed.');
      if (active) await closeChat(q, p, active.chat, 'closed');
    });
    return { ok: true };
  } },
];
