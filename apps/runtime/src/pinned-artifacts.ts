import type { ArtifactPin } from '@koup-agents/contracts';
import { artifactViews } from './artifacts.ts';
import type { Q } from './db.ts';
import { isoReq } from './util.ts';

const PAGE_SIZE = 40;

// Resolve only IDs first. A permitted original is not authority to show an
// added view, and a denied revision must never fall back to the original.
export async function pinnedArtifacts(q: Q, user: string, page = 0) {
  const candidates = await q<{conversation_id:string; message_id:string}[]>`
    select v.conversation_id,v.message_id from app.conversation c
    join app.artifact_view root on root.conversation_id=c.id and root.pinned
    join app.artifact_view v on v.message_id=root.pinned_message_id
      and v.artifact_id=root.message_id and v.conversation_id=c.id
    where c.user_id=${user} and c.archived_at is null and app_private.conversation_visible(${user},c.id)
    order by v.created_at desc,v.message_id desc limit ${PAGE_SIZE + 1} offset ${page * PAGE_SIZE}`;
  const byChat = new Map<string,string[]>();
  for (const {conversation_id, message_id} of candidates.slice(0,PAGE_SIZE)) {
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
      select c.id,c.title,v.message_id,v.created_at,m.agent_id,left(m.content,240) as lead
      from app.artifact_view v join app.conversation c on c.id=v.conversation_id
      join app.artifact_view root on root.message_id=v.artifact_id and root.pinned and root.pinned_message_id=v.message_id
      join app.message m on m.id=v.message_id and m.conversation_id=c.id
      where v.message_id=any(${allowed}::uuid[]) and c.user_id=${user} and c.archived_at is null
        and app_private.conversation_visible(${user},c.id)
      order by v.created_at desc,v.message_id desc limit ${PAGE_SIZE}`;
    for (const row of rows) {
      const first = row.lead.trim().split('\n',1)[0].replace(/^#{1,6}\s+|[*`]/g,'').trim();
      pins.push({conversationId:row.id, conversationTitle:row.title, messageId:row.message_id,
        title:first.slice(0,100) || 'Saved answer', agentId:row.agent_id, createdAt:isoReq(row.created_at)});
    }
  }
  return {pins, more:candidates.length > PAGE_SIZE};
}
