import { ARTIFACT_PIN_LIMIT, artifactTitleLead, protectUploadTitle, type ArtifactPin } from '@koup-agents/contracts';
import { artifactViews } from './artifacts.ts';
import type { Q } from './db.ts';
import { isoReq } from './util.ts';

// Match the old tracker requests in workspaceModel, including the common
// "tax manager" transcription. A negated upload comparison is still an ad
// report. An upload claim in the title itself needs evidence either way.
const tracker = String.raw`\m(agent (task|tax) manager|pending (ad |creative )?uploads?|pending to be uploaded|waiting (for|to be) upload(ed)?|upload (queue|tracker|status|tasks?)|ads? (to upload|pending upload)|uploads? (are |still )?pending)\M`;
const comparison = String.raw`\m(compare|comparison|campaigns?|ad sets?|performance|roas|spend|without|exclude|except|ignore|skip|no|not|never|don't|don’t|versus|vs|instead of)\M`;

// The candidate window never depends on the search term. A revoked title
// cannot affect which openable pins match a search. Expose no skipped IDs,
// counts or pagination hints. Resolve titles only after checking both views.
export async function pinnedArtifacts(q: Q, user: string) {
  const candidates = await q<{conversation_id:string; message_id:string}[]>`
    select v.conversation_id,v.message_id from app.conversation c
    join app.artifact_view root on root.conversation_id=c.id and root.pinned
    join app.artifact_view v on v.message_id=root.pinned_message_id
      and v.artifact_id=root.message_id and v.conversation_id=c.id
    where c.user_id=${user} and c.archived_at is null and app_private.conversation_visible(${user},c.id)
    order by v.created_at desc,v.message_id desc limit ${ARTIFACT_PIN_LIMIT}`;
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
    // Only a refresh needs the authorized original's bounded lead. Keep
    // both the question and report details out of the projection.
    const rows = await q`
      with selected as (
        select c.id,c.title,v.message_id,v.created_at,v.artifact_id
        from app.artifact_view v join app.conversation c on c.id=v.conversation_id
        join app.artifact_view root on root.message_id=v.artifact_id and root.conversation_id=c.id
          and root.pinned and root.pinned_message_id=v.message_id
        where v.message_id=any(${allowed}::uuid[]) and c.user_id=${user} and c.archived_at is null
          and app_private.conversation_visible(${user},c.id)
        order by v.created_at desc,v.message_id desc limit ${ARTIFACT_PIN_LIMIT}
      ), titles as (
        select a.id,a.agent_id,v.action,left(a.content,240) as lead,
          (question.content ~* ${tracker}
            and regexp_replace(question.content,'did you not check|why not','','gi') !~* ${comparison}) as historical,
          exists(select from app.run_event e where e.seq=any(v.report_seqs)
            and e.run_id=a.run_id and e.conversation_id=v.conversation_id and e.type='tool.started'
            and e.data->>'name'='report' and e.data->'input'->>'name'='creative_uploads') as verified
        from (select message_id from selected union select artifact_id from selected) ids
        join app.artifact_view v on v.message_id=ids.message_id
        join app.message a on a.id=v.message_id and a.conversation_id=v.conversation_id and a.role='assistant'
        join app.card k on k.id=a.card_id and k.conversation_id=a.conversation_id and k.acting_user_id=${user}
        join app.card root_card on root_card.id=coalesce(k.root_card_id,k.id) and root_card.conversation_id=k.conversation_id
          and root_card.acting_user_id=k.acting_user_id and app_private.card_access_ok(root_card)
        join app.message question on question.id::text=root_card.input->>'messageId' and question.conversation_id=a.conversation_id
          and question.role='user' and question.author_user_id=k.acting_user_id
      )
      select s.id,s.title,s.message_id,s.created_at,pin.agent_id,pin.action,pin.lead,pin.historical,pin.verified,
        case when pin.action='refresh' then original.lead end as original_lead,
        original.historical as original_historical,original.verified as original_verified
      from selected s join titles pin on pin.id=s.message_id join titles original on original.id=s.artifact_id
      order by s.created_at desc,s.message_id desc`;
    for (const row of rows) {
      const lead = artifactTitleLead(row.lead);
      const protect = protectUploadTitle({lead,historical:row.historical,verifiedUploads:row.verified},row.action,
        row.original_lead == null ? undefined : {lead:artifactTitleLead(row.original_lead),
          historical:row.original_historical,verifiedUploads:row.original_verified});
      pins.push({conversationId:row.id, conversationTitle:row.title, messageId:row.message_id,
        title:protect ? 'Creative uploads' : lead.slice(0,100) || 'Saved answer', agentId:row.agent_id, createdAt:isoReq(row.created_at)});
    }
  }
  return {pins};
}
