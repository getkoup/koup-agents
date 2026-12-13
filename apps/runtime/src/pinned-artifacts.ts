import type { ArtifactPin } from '@koup-agents/contracts';
import { artifactViews } from './artifacts.ts';
import type { Q } from './db.ts';
import { isoReq } from './util.ts';

const PAGE_SIZE = 40;
type Options = { search?:string; before?:string; messageId?:string };

// Search titles across chats, but resolve only IDs until the original and
// selected revision both pass. Limit the work even for a fully revoked page.
export async function pinnedArtifacts(q: Q, user: string, {search='',before,messageId}: Options = {}) {
  const term = search.trim().toLowerCase();
  const candidates = await q<{conversation_id:string; message_id:string}[]>`
    select v.conversation_id,v.message_id from app.conversation c
    join app.artifact_view root on root.conversation_id=c.id and root.pinned
    join app.artifact_view v on v.message_id=root.pinned_message_id
      and v.artifact_id=root.message_id and v.conversation_id=c.id
    join app.message m on m.id=v.message_id and m.conversation_id=c.id
    join app.agent a on a.id=m.agent_id
    join app.app_user u on u.id=c.user_id
    where c.user_id=${user} and c.archived_at is null and app_private.conversation_visible(${user},c.id)
      and (${before ?? null}::timestamptz is null or
        (date_trunc('milliseconds',v.created_at),v.message_id)<(${before ?? null}::timestamptz,${messageId ?? null}::uuid))
      and (${term}='' or strpos(lower(c.title),${term})>0
        or strpos(lower(case when a.id='mother' then u.persona_name else a.name end),${term})>0
        or strpos(lower(app_private.artifact_title(m.content)),${term})>0)
    order by date_trunc('milliseconds',v.created_at) desc,v.message_id desc limit ${PAGE_SIZE * 2}`;
  const byChat = new Map<string,string[]>();
  for (const {conversation_id, message_id} of candidates) {
    const ids = byChat.get(conversation_id) ?? [];
    ids.push(message_id);
    byChat.set(conversation_id,ids);
  }
  const allowed: string[] = [];
  for (const [chat, ids] of byChat) {
    const views = await artifactViews(q,user,chat,ids);
    for (const view of views) {
      if (view.messageId === view.pinnedMessageId && ids.includes(view.messageId)) allowed.push(view.messageId);
    }
  }
  const pins: ArtifactPin[] = [];
  if (allowed.length) {
    const rows = await q`
      select c.id,c.title,v.message_id,v.created_at,m.agent_id,app_private.artifact_title(m.content) as lead
      from app.artifact_view v join app.conversation c on c.id=v.conversation_id
      join app.artifact_view root on root.message_id=v.artifact_id and root.pinned and root.pinned_message_id=v.message_id
      join app.message m on m.id=v.message_id and m.conversation_id=c.id
      where v.message_id=any(${allowed}::uuid[]) and c.user_id=${user} and c.archived_at is null
        and app_private.conversation_visible(${user},c.id)
      order by date_trunc('milliseconds',v.created_at) desc,v.message_id desc limit ${PAGE_SIZE + 1}`;
    for (const row of rows) {
      pins.push({conversationId:row.id, conversationTitle:row.title, messageId:row.message_id,
        title:row.lead, agentId:row.agent_id, createdAt:isoReq(row.created_at)});
    }
  }
  return {pins:pins.slice(0,PAGE_SIZE), more:pins.length > PAGE_SIZE};
}
