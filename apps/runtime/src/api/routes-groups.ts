import { z } from 'zod';
import type { AccessLevel, Client, ClientGroupMessage } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { createCard } from '../cards.ts';
import { db } from '../db.ts';
import { subscribe, TOPIC, publish } from '../hub.ts';
import { mapClient, mapGroupMessage } from '../mappers.ts';
import { isKillSwitchOn } from '../settings.ts';
import { forbidden, HttpError, isUuid, notFound, type Row } from '../util.ts';
import { LiveStream } from './live.ts';
import { visibleIds } from './http.ts';
import type { Ctx } from './http.ts';
import type { Route } from './router.ts';

async function liaisonLevel(c: Ctx): Promise<AccessLevel> {
  const [grant] = await db()`select app_private.agent_level(${c.user.id},'client_liaison') as level,
    app_private.tool_allowed(${c.user.id},'client_liaison','read_client_group') as readable`;
  return grant?.readable ? grant.level as AccessLevel : 0;
}

/** Liaison level >= 1 plus access to the client. Unknown and hidden clients look the same. */
async function groupAccess(c: Ctx): Promise<string> {
  const clientId = c.params.clientId!;
  if ((await liaisonLevel(c)) < 1) throw forbidden('You do not have access to client groups.');
  if (!isUuid(clientId) || !(await visibleIds(c.user)).includes(clientId)) throw notFound('No client by that name in your accounts.');
  return clientId;
}

export const groupRoutes: Route[] = [
  { method: 'GET', path: '/client-groups', auth: 'user', async handler(c) {
    if ((await liaisonLevel(c)) < 1) throw forbidden('You do not have access to client groups.');
    const ids = await visibleIds(c.user);
    const q = db();
    const clients = await q`select * from app.client_roster where client_id = any(${ids}::uuid[]) order by ordinal`;
    const last = await q`select distinct on (client_id) * from app.client_group_message where client_id = any(${ids}::uuid[]) order by client_id, created_at desc`;
    const byClient = new Map<string, Row>(last.map((m: Row) => [m.client_id, m]));
    return { groups: clients.map((cl: Row) => ({ client: mapClient(cl) as Client, lastMessage: byClient.has(cl.client_id) ? (mapGroupMessage(byClient.get(cl.client_id)!) as ClientGroupMessage) : null })) };
  } },

  { method: 'GET', path: '/client-groups/:clientId/messages', auth: 'user', async handler(c) {
    const clientId = await groupAccess(c);
    const limit = Math.min(200, Math.max(1, Number(c.url.searchParams.get('limit') ?? 100) || 100));
    const rows = await db()`select * from (select * from app.client_group_message where client_id = ${clientId} order by created_at desc, id desc limit ${limit}) m order by created_at asc, id asc`;
    return { messages: rows.map(mapGroupMessage) };
  } },

  { method: 'POST', path: '/client-groups/:clientId/messages', auth: 'user', async handler(c) {
    const clientId = await groupAccess(c);
    const [allowed] = await db()`select app_private.tool_allowed(${c.user.id},'client_liaison','post_to_client_group') as ok`;
    if (!allowed?.ok) throw forbidden('Posting needs assign permission and the posting skill.');
    const body = await c.body(z.object({ body: z.string().trim().min(1).max(2000), as: z.enum(['client', 'staff']) }).strict());
    const q = db();
    if (body.as === 'client' && !c.user.canKillSwitch) throw forbidden('Only the Owner may simulate an incoming client message.');
    if (body.as === 'client' && (await isKillSwitchOn(q))) throw new HttpError('kill_switch', 'The kill switch is on. Messages are paused.');
    const row = await q.begin(async (tx) => {
      const [m] = await tx`insert into app.client_group_message (client_id, author_kind, author_label, author_user_id, body)
                           values (${clientId}, ${body.as}, ${body.as === 'client' ? 'Client' : c.user.displayName}, ${c.user.id}, ${body.body}) returning *`;
      if (body.as === 'client') {
        const [sys] = await tx`select id from app.app_user where role = 'system' limit 1`;
        if (!sys) throw new HttpError('internal', 'System user is missing.');
        const [cl] = await tx`select name from app.client_roster where client_id = ${clientId}`;
        await createCard(tx, {
          kind: 'client_message', agentId: 'client_liaison', clientId, title: `Client message: ${body.body.replace(/\s+/g, ' ').slice(0, 80)}`,
          input: { text: body.body, data: { message_id: m!.id, client: cl?.name } }, origin: 'client_group', actingUserId: sys.id, clientScope: [clientId], interactive: true,
          createdByUserId: c.user.id, actor: { kind: 'user', id: c.user.id },
        });
      }
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'client_group_post', targetType: 'client', targetId: clientId, clientId, outcome: 'allowed', details: { as: body.as } });
      return m!;
    });
    publish(TOPIC.group, { clientId });
    return mapGroupMessage(row) as ClientGroupMessage;
  } },

  { method: 'GET', path: '/client-groups/:clientId/stream', auth: 'user', live: true, async handler(c) {
    const clientId = await groupAccess(c);
    const last = c.req.headers.get('last-event-id') ?? c.url.searchParams.get('after');
    return new LiveStream(async (sink) => {
      const q = db();
      let cursor: Date;
      let lastId = '';
      if (last && isUuid(last)) {
        const [m] = await q`select created_at from app.client_group_message where id = ${last} and client_id = ${clientId}`;
        cursor = m ? new Date(m.created_at) : new Date();
        lastId = last;
      } else cursor = new Date();
      const sent = new Set<string>(lastId ? [lastId] : []);
      let busy = false, dead = false;
      const poll = async () => {
        if (busy || dead) return;
        busy = true;
        try {
          await groupAccess(c);
          const rows = await q`select * from app.client_group_message where client_id = ${clientId} and created_at >= ${cursor} order by created_at, id limit 200`;
          for (const r of rows) {
            if (sent.has(r.id)) continue;
            sent.add(r.id);
            sink.send(r.id, 'client_group.message', { type: 'client_group.message', message: mapGroupMessage(r) });
          }
          if (rows.length) cursor = new Date(rows[rows.length - 1]!.created_at);
          if (sent.size > 1000) for (const k of [...sent].slice(0, 500)) sent.delete(k);
        } catch { /* retry */ } finally { busy = false; }
      };
      const off = subscribe(TOPIC.group, () => void poll());
      const t = setInterval(() => void poll(), 700);
      void poll();
      return () => { dead = true; off(); clearInterval(t); };
    });
  } },
];

