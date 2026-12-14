import { artifactIntent, artifactPromotion, artifactTitleFallback, artifactTitleLead, bookingReportsOnly,
  isArtifactAnswer, type ArtifactView } from '@koup-agents/contracts';
import { z } from 'zod';
import type { Q } from './db.ts';
import { permittedReports, REPORT_RUN_LIMIT, reportHistory } from './report-events.ts';
import { bad, conflict, isUuid, isoReq, matchesClientScope, notFound, type Row } from './util.ts';

const missing = () => notFound('This artifact is unavailable in this chat.');

type BookingRevision = { artifactId:string; inputs:string; first:number; last:number; sourceId?:string };
const MAX_REFRESH_DEPTH = 16;

// Keep predecessor IDs, prompts and answers private. A refresh can borrow
// a booking title only along its exact selected path to a safe addition.
export async function artifactViews(q: Q, user: string, chat: string, message?: string | string[]): Promise<ArtifactView[]> {
  const revisions = new Map<string,BookingRevision>();
  const views = await authorizedViews(q,user,chat,message,revisions);
  // A targeted pin or an older link can omit predecessors from the board.
  // Batch those checks under the same grants, without returning extra views.
  const seen = new Set(views.map(v=>v.messageId));
  let remaining = 400;
  for (let depth=0; depth<MAX_REFRESH_DEPTH && remaining; depth++) {
    const ids = new Set<string>();
    for (const {sourceId} of revisions.values()) {
      if (sourceId && !seen.has(sourceId)) ids.add(sourceId);
    }
    if (!ids.size || ids.size>remaining) break;
    remaining -= ids.size;
    for (const id of ids) seen.add(id);
    await authorizedViews(q,user,chat,[...ids],revisions);
  }
  for (const view of views) {
    if (view.action!=='refresh') continue;
    let current = revisions.get(view.messageId);
    // Strict report order also excludes cycles and later siblings.
    for (let depth=0; depth<MAX_REFRESH_DEPTH && current?.sourceId; depth++) {
      const prior = revisions.get(current.sourceId);
      if (!prior || prior.artifactId!==view.artifactId || prior.last>=current.first || prior.inputs!==current.inputs) break;
      if (!prior.sourceId) view.verifiedBookingSource = true;
      current = prior;
    }
  }
  return views;
}

// A message is the durable identity of a view. The server resolves the parent,
// dates and report inputs. Callers cannot post a report number or a layout.
async function authorizedViews(q: Q, user: string, chat: string, message?: string | string[], revisions?: Map<string,BookingRevision>): Promise<ArtifactView[]> {
  const ids = typeof message === 'string' ? [message] : message ?? null;
  const rows = await q`
    with recent as (
      select v.* from app.artifact_view v where v.conversation_id=${chat}
        and (${ids}::uuid[] is null or v.message_id=any(${ids}::uuid[]))
      order by v.created_at desc, v.message_id desc limit 400
    ), originals as (
      select a.* from app.artifact_view a join recent r on a.message_id=r.artifact_id
    )
    select v.*, r.id as run_id, root.pinned_message_id as pin,
      request.input->'artifact' as intent, left(question.content,8000) as question,
      case when question.id is not null then left(m.content,240) end as lead from (
      select * from recent union
      select * from originals union
      select p.* from app.artifact_view p join originals a on p.message_id=a.pinned_message_id
        and p.artifact_id=a.message_id and a.pinned
    ) v join app.artifact_view root on root.message_id=v.artifact_id and root.conversation_id=v.conversation_id
    join app.message m on m.id=v.message_id and m.conversation_id=v.conversation_id and m.role='assistant' and m.visibility='chat'
    join app.run r on r.id=m.run_id and r.status='succeeded' and r.card_id=m.card_id and r.agent_id=m.agent_id
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=v.conversation_id and c.acting_user_id=${user}
    left join app.card request on ${!!revisions}::boolean and v.action in ('add','refresh')
      and request.id=coalesce(c.root_card_id,c.id) and request.conversation_id=v.conversation_id
      and request.acting_user_id=c.acting_user_id and request.kind='question' and request.origin='user'
      and request.status not in ('failed','cancelled') and app_private.card_access_ok(request)
    left join app.message question on question.id::text=request.input->>'messageId'
      and question.conversation_id=v.conversation_id and question.role='user' and question.author_user_id=c.acting_user_id
    where (select app_private.conversation_visible(${user},${chat}))
      and c.status not in ('failed','cancelled') and app_private.card_access_ok(c)
      and app_private.artifact_tools_allowed(c,r.id)
      and not exists(select from app.run_event e where e.run_id=r.id and e.type='tool.started'
        and e.data->>'name' in ('report','booking_counts') and not (e.seq=any(v.report_seqs)))
    order by v.created_at desc, v.message_id desc`;
  const allowed = await permittedReports(q,user,chat,rows.flatMap(r => r.report_seqs.map(Number)));
  // Older views may predate the period requirement. Resolve the original
  // events exactly as on save, without guessing dates from today's cutoff.
  const runs = [...new Set(allowed.values())];
  const verified = new Map<number,Reports[number]>();
  for (let i=0; i<runs.length; i+=REPORT_RUN_LIMIT) {
    const reports = await reportHistory(q,user,chat,{runs:runs.slice(i,i+REPORT_RUN_LIMIT)});
    for (const report of reports) if (resolved(report)) verified.set(report.seq,report);
  }
  const visible = rows.filter(row => row.report_seqs.every((seq:string) =>
    allowed.get(Number(seq)) === row.run_id && verified.has(Number(seq))));
  const roots = new Set(visible.filter(r => r.action === 'create').map(r => r.message_id));
  const pins = new Map(visible.filter(r => r.message_id === r.pin).map(r => [r.artifact_id,r.message_id]));
  return visible.filter(r => roots.has(r.artifact_id)).map(r => {
    const pinnedMessageId = pins.get(r.artifact_id);
    const reportSeqs:number[] = r.report_seqs.map(Number);
    if (revisions && r.question && r.intent?.action===r.action && isUuid(r.intent.sourceId) &&
        artifactIntent(r.question)===r.action) {
      const reports = reportSeqs.map(seq=>verified.get(seq)!);
      const title = {lead:artifactTitleLead(r.lead),question:r.question,reports:reports.map(p=>p.input.name!)};
      if (bookingReportsOnly(title.reports) && !artifactTitleFallback(title,r.action) &&
          (r.action==='refresh' || /\b(?:bookings?|appointments?)\b/i.test(title.question+' '+title.lead))) {
        revisions.set(r.message_id,{artifactId:r.artifact_id,inputs:reportKey(reports),
          first:Math.min(...reportSeqs),last:Math.max(...reportSeqs),
          sourceId:r.action==='refresh' ? r.intent.sourceId : undefined});
      }
    }
    return {
      messageId:r.message_id, artifactId:r.artifact_id, action:r.action, pinned:!!pinnedMessageId, pinnedMessageId,
      reportSeqs, createdAt:isoReq(r.created_at),
    };
  });
}

type Reports = Awaited<ReturnType<typeof reportHistory>>;

function resolved({input,period}: Reports[number]) {
  return !!period || input.name === 'creative_uploads' || input.name === 'stuck_opportunities';
}

// Every report call in the answer must have a successful, scoped reference.
// In particular, a supported report cannot mask another failed or unknown one.
async function answerReports(q: Q, user: string, chat: string, run: string) {
  const starts = await q<{seq:string}[]>`
    select seq from app.run_event where run_id=${run} and conversation_id=${chat}
      and type='tool.started' and data->>'name' in ('report','booking_counts') order by seq limit 1001`;
  if (!starts.length) {
    // Never promote an answer that may have reused a failed attempt's data
    // without recording a fresh successful read of its own.
    const [previous] = await q`select 1 from app.run r join app.run_event e on e.card_id=r.card_id
      where r.id=${run} and e.run_id<>r.id and e.conversation_id=${chat} and e.type='tool.started'
        and e.data->>'name' in ('report','booking_counts') limit 1`;
    return previous ? undefined : [];
  }
  if (starts.length > 1000) return;
  const seqs = starts.map(e => Number(e.seq));
  const allowed = await permittedReports(q,user,chat,seqs);
  if (!seqs.every(seq => allowed.get(seq) === run)) return;
  const seq = seqs[0]!;
  const reports = await reportHistory(q,user,chat,{seq,forArtifact:true});
  if (reports.length === seqs.length && reports.every(r => allowed.has(r.seq) && resolved(r))) return reports;
}

// A missing board entry can mean revoked access or an older saved view. Never
// infer an unsaved preview from absence alone.
export async function artifactBoard(q: Q, user: string, chat: string, link: string | null) {
  const views = await artifactViews(q,user,chat);
  if (!isUuid(link) || views.some(v => v.messageId === link)) return { views };
  const older = await artifactViews(q,user,chat,link);
  if (older.some(v => v.messageId === link)) {
    const known = new Set(views.map(v => v.messageId));
    return { views:views.concat(older.filter(v => !known.has(v.messageId))) };
  }
  const [preview] = await q<{id:string;run_id:string;content:string}[]>`
    select m.id,m.run_id,m.content from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id
    join app.card c on c.id=r.card_id and c.conversation_id=m.conversation_id and c.acting_user_id=${user}
    where m.id=${link} and m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat' and r.status='succeeded'
      and c.status not in ('failed','cancelled')
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
      and r.agent_id=m.agent_id and r.agent_id=c.agent_id and app_private.artifact_tools_allowed(c,r.id)
      and not exists(select from app.artifact_view where message_id=m.id)
      and not exists(select from app.run_event e where e.run_id=r.id and e.type='route')`;
  if (!preview || !isArtifactAnswer(preview.content) || !await answerReports(q,user,chat,preview.run_id)) return { views };
  return { views, previewId:preview.id };
}

function reportInputs(reports: Reports) {
  return reports.map(({input, period}) => {
    const { name, client_id, level, dimension, entity, task_stage, offset, stale_days, limit } = input;
    const statuses = Array.isArray(input.statuses) ? [...input.statuses].sort() : undefined;
    return { name, client_id, ...period, level, dimension, entity, statuses, task_stage, stale_days, offset, limit };
  });
}

function reportKey(reports: Reports) {
  return JSON.stringify(reportInputs(reports).map(input=>JSON.stringify(input)).sort());
}

async function sourceView(q: Q, user: string, chat: string, id: string) {
  const source = (await authorizedViews(q,user,chat,id)).find(v => v.messageId === id);
  if (!source) throw missing();
  const seq = source.reportSeqs[0];
  const reports = seq ? (await reportHistory(q,user,chat,{seq,forArtifact:true})).filter(r => source.reportSeqs.includes(r.seq)) : [];
  if (reports.length !== source.reportSeqs.length || !reports.every(resolved)) throw missing();
  return { source, reports };
}

export async function artifactRequest(q: Q, user: string, chat: string, body: {
  content: string; artifactSourceId?: string; clientId?: string;
}, recipient?: string) {
  // A legacy composer must not accidentally launch a new run for a shortcut.
  if (artifactPromotion(body.content)) throw bad('Choose Save as artifact on the answer you mean.');
  const action = artifactIntent(body.content);
  if (!action || action === 'create') {
    if (body.artifactSourceId) throw bad('Choose Add or Refresh to update an artifact.');
    if (!action) return;
    return { artifact: { action }, text: body.content.replace(/^\s*\/artifact\s+/i, '') };
  }
  if (!body.artifactSourceId) throw bad('Open the artifact you want to update first.');
  const {source, reports} = await sourceView(q,user,chat,body.artifactSourceId);
  const clients = [...new Set(reports.map(r => r.input.client_id).filter(isUuid))];
  if (!reports.length) throw bad('Choose an artifact view with a connected report to add or refresh.');
  if (body.clientId && !clients.includes(body.clientId)) throw bad('Choose the client for this artifact.');
  if (action === 'refresh' && body.clientId && clients.length > 1) {
    throw bad('Clear the client selection to refresh all clients in this artifact.');
  }
  const scope = body.clientId ? [body.clientId] : clients;
  const selected = reports.filter(r => r.input.client_id && scope.includes(r.input.client_id));
  if (recipient) {
    // Recheck the selected inputs for the actual recipient as well as the
    // original reader. Mira may rerun a report she read herself, or ask a
    // specialist for one it read.
    const allowed = await permittedReports(q,user,chat,selected.map(r => r.seq),recipient);
    if (selected.some(r => !allowed.has(r.seq))) throw missing();
  }
  const inputs = reportInputs(selected).map((input,i) => ({reportNumber:selected[i]!.seq,...input}));
  const request = action === 'refresh'
    ? 'Read these reports again with the same clients, filters, dates and time zones. For single-window booking_counts use the dedicated tool when available. Otherwise use the approved report tool or route to the assigned specialist. Preserve both windows of a comparison. Return a fresh answer. Do not take other actions.'
    : body.content;
  return {
    artifact: { action, sourceId:source.messageId },
    scope, text: request + '\nSelected report inputs: ' + JSON.stringify(inputs),
  };
}

const intent = z.discriminatedUnion('action', [
  z.object({action:z.literal('create')}),
  z.object({action:z.enum(['add','refresh']),sourceId:z.string().uuid()}),
]);

// Never persist resolved report inputs on a queued question. Resolve the
// original message again for both the root and any downstream specialist.
export async function artifactAtDispatch(q: Q, card: Row, root: Row | undefined) {
  const source = root ?? card;
  const value = source.input?.artifact;
  if (value == null) return;
  const parsed = intent.safeParse(value);
  if (!parsed.success) throw missing();
  const target = parsed.data;
  if (target.action === 'create') return;
  const [message] = await q`select content from app.message where role='user'
    and id=${source.input.messageId} and author_user_id=${card.acting_user_id}
    and conversation_id=${card.conversation_id}`;
  if (!card.agent_id || !message || artifactIntent(message.content) !== target.action) throw missing();
  const request = await artifactRequest(q,card.acting_user_id,card.conversation_id,{
    content:message.content, artifactSourceId:target.sourceId, clientId:source.client_id ?? undefined,
  },card.agent_id);
  if (!request?.scope?.length || !matchesClientScope(source,request.scope) ||
      !matchesClientScope(card,request.scope)) throw missing();
  return root ? undefined : request.text;
}

// Delivery and manual promotion share the same eligibility check. Bind to the
// actual root question even if other questions were queued in the meantime.
export async function saveArtifact(q: Q, user: string, chat: string, message: string, promote = false) {
  const [row] = await q`
    select root.input->'artifact' as intent, question.id as request_id, question.content,
      m.run_id, m.content as answer,
      exists(select from app.run_event e where e.run_id=r.id and e.type='route') as routed
    from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id and r.agent_id=m.agent_id
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=m.conversation_id
    join app.card root on root.id=coalesce(c.root_card_id,c.id) and root.conversation_id=m.conversation_id
    join app.message question on question.id::text=root.input->>'messageId' and question.conversation_id=m.conversation_id
    where m.id=${message} and m.conversation_id=${chat} and m.role='assistant' and m.visibility='chat'
      and r.status='succeeded' and c.status not in ('cancelled','failed') and c.kind in ('question','handoff')
      and root.kind='question' and root.origin='user' and root.acting_user_id=${user} and c.acting_user_id=${user}
      and question.role='user' and question.author_user_id=${user}
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
      and app_private.artifact_tools_allowed(c,r.id)
      and root.status not in ('cancelled','failed')
    for update of question`;
  if (!row) return false;
  if (row.routed) return promote ? false : undefined;
  if (!isArtifactAnswer(row.answer)) return false;
  const request = intent.safeParse(promote ? {action:'create'} : row.intent);
  if (!request.success || (!promote && artifactIntent(row.content) !== request.data.action)) return false;
  const target = request.data;
  const reports = await answerReports(q,user,chat,row.run_id);
  if (!reports) return false;
  let root = message;
  // Multiple specialists can answer one request. Serialize on its question
  // above and attach the later successes to the first saved answer.
  if (target.action === 'create' && !promote) {
    const [existing] = await q`select artifact_id from app.artifact_view
      where request_id=${row.request_id} and conversation_id=${chat}`;
    if (existing) root = existing.artifact_id;
  }
  if (target.action !== 'create') {
    const prior = await sourceView(q,user,chat,target.sourceId);
    root = prior.source.artifactId;
    const required = prior.reports;
    if (!reports.length || reports.some(r => !required.some(p => p.input.client_id === r.input.client_id))) return false;
    if (target.action === 'refresh' && reportKey(required)!==reportKey(reports)) return false;
  }
  const action = root !== message && target.action === 'create' ? 'add' : target.action;
  const requestId = !promote && action === 'create' ? row.request_id : null;
  await q`insert into app.artifact_view (message_id, conversation_id, artifact_id, action, request_id, report_seqs)
    values (${message},${chat},${root},${action},${requestId},${reports.map(r => r.seq)}::bigint[])
    on conflict (message_id) do nothing`;
  return true;
}

export async function pinArtifact(q: Q, user: string, chat: string, id: string, pinned: boolean,
  messageId = id, previousMessageId?: string) {
  const views = await authorizedViews(q,user,chat,messageId);
  const view = views.find(v => v.messageId === messageId && v.artifactId === id);
  if (!view || (previousMessageId && previousMessageId !== view.pinnedMessageId)) throw missing();
  // Only replace a pin the caller saw and can still open. A stale tab cannot
  // unpin a different revision, even if both tabs belong to the same person.
  const [changed] = await q`update app.artifact_view set pinned=${pinned}, pinned_message_id=${pinned ? messageId : null}
    where conversation_id=${chat} and message_id=${id} and action='create'
      and (pinned_message_id is null or pinned_message_id=${messageId}
        or (${pinned}::boolean and pinned_message_id=${previousMessageId ?? null}))
      and app_private.conversation_visible(${user},conversation_id) returning message_id`;
  if (!changed) throw conflict('The pin changed. Reopen the artifact before pinning a view.');
}
