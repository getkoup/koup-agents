import { artifactIntent, GHL_REPORTS, isArtifactAnswer, type ArtifactView } from '@koup-agents/contracts';
import { z } from 'zod';
import type { Q } from './db.ts';
import { REPORT_RUN_LIMIT, reportHistory } from './report-events.ts';
import { bad, isUuid, isoReq, notFound } from './util.ts';

const missing = () => notFound('This artifact is unavailable in this chat.');

// Report grants can change independently of conversation access. Check all
// references together, including the additional grants used by connected reads.
async function permittedReports(q: Q, user: string, chat: string, seqs: number[]) {
  const allowed = new Map<number,string>();
  if (!seqs.length) return allowed;
  const rows = await q<{seq:string;run_id:string}[]>`
    select e.seq,e.run_id from app.run_event e join app.run r on r.id=e.run_id
    join app.user_client_access u on u.user_id=${user} and u.client_id::text=e.data->'input'->>'client_id'
    where e.seq=any(${seqs}::bigint[]) and e.conversation_id=${chat} and e.type='tool.started'
      and e.data->>'name'='report' and app_private.tool_allowed(${user},r.agent_id,'report')
      and (e.data->'input'->>'name'<>'lead_quality' or app_private.connection_complete(u.client_id,'meta'))
      and case
        when e.data->'input'->>'name'='record_list' then app_private.tool_allowed(${user},r.agent_id,'query_data')
          and app_private.connection_complete(u.client_id,
            case when e.data->'input'->>'entity'='contact' then 'ghl' else 'meta' end)
        when e.data->'input'->>'name'=any(${GHL_REPORTS}::text[]) then app_private.connection_complete(u.client_id,'ghl')
        when e.data->'input'->>'name'='creative_uploads' then app_private.artifact_upload_allowed(${user},r.agent_id,u.client_id)
        else true end`;
  for (const row of rows) allowed.set(Number(row.seq),row.run_id);
  return allowed;
}

// A message is the durable identity of a view. The server resolves the parent,
// dates and report inputs. Callers cannot post a report number or a layout.
export async function artifactViews(q: Q, user: string, chat: string, message?: string): Promise<ArtifactView[]> {
  const rows = await q`
    with recent as (
      select v.* from app.artifact_view v where v.conversation_id=${chat}
        and (${message ?? null}::uuid is null or v.message_id=${message ?? null})
      order by v.created_at desc, v.message_id desc limit 400
    )
    select v.*, r.id as run_id, root.pinned as root_pinned from (
      select * from recent union
      select a.* from app.artifact_view a join recent r on a.message_id=r.artifact_id
    ) v join app.artifact_view root on root.message_id=v.artifact_id and root.conversation_id=v.conversation_id
    join app.message m on m.id=v.message_id and m.conversation_id=v.conversation_id
    join app.run r on r.id=m.run_id and r.status='succeeded' and r.card_id=m.card_id
    join app.card c on c.id=r.card_id and c.conversation_id=v.conversation_id and c.acting_user_id=${user}
    where (select app_private.conversation_visible(${user},${chat}))
      and app_private.card_access_ok(c)
    order by v.created_at desc, v.message_id desc`;
  const allowed = await permittedReports(q,user,chat,rows.flatMap(r => r.report_seqs.map(Number)));
  // Older views may predate the period requirement. Resolve the original
  // events exactly as on save, without guessing dates from today's cutoff.
  const runs = [...new Set(allowed.values())];
  const verified = new Set<number>();
  for (let i=0; i<runs.length; i+=REPORT_RUN_LIMIT) {
    const reports = await reportHistory(q,user,chat,{runs:runs.slice(i,i+REPORT_RUN_LIMIT),forArtifact:true});
    for (const report of reports) if (resolved(report)) verified.add(report.seq);
  }
  const visible = rows.filter(row => row.report_seqs.every((seq:string) =>
    allowed.get(Number(seq)) === row.run_id && verified.has(Number(seq))));
  const roots = new Set(visible.filter(r => r.action === 'create').map(r => r.message_id));
  return visible.filter(r => roots.has(r.artifact_id)).map(r => ({
    messageId:r.message_id, artifactId:r.artifact_id, action:r.action, pinned:r.root_pinned,
    reportSeqs:r.report_seqs.map(Number), createdAt:isoReq(r.created_at),
  }));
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
      and type='tool.started' and data->>'name'='report' order by seq limit 1001`;
  if (!starts.length) return [];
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
    where m.id=${link} and m.conversation_id=${chat} and m.role='assistant' and r.status='succeeded'
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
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

async function sourceView(q: Q, user: string, chat: string, id: string) {
  const source = (await artifactViews(q,user,chat,id)).find(v => v.messageId === id);
  if (!source) throw missing();
  const seq = source.reportSeqs[0];
  const reports = seq ? (await reportHistory(q,user,chat,{seq,forArtifact:true})).filter(r => source.reportSeqs.includes(r.seq)) : [];
  if (reports.length !== source.reportSeqs.length || !reports.every(resolved)) throw missing();
  return { source, reports };
}

export async function artifactRequest(q: Q, user: string, chat: string, body: {
  content: string; artifactSourceId?: string; clientId?: string;
}) {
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
  const inputs = reportInputs(selected).map((input,i) => ({reportNumber:selected[i]!.seq,...input}));
  const request = action === 'refresh'
    ? 'Read these reports again with the same clients, filters and dates using the report tool. Return a fresh answer. Do not take other actions.'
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
    where m.id=${message} and m.conversation_id=${chat} and m.role='assistant'
      and r.status='succeeded' and c.status not in ('cancelled','failed') and c.kind in ('question','handoff')
      and root.kind='question' and root.origin='user' and root.acting_user_id=${user} and c.acting_user_id=${user}
      and question.role='user' and question.author_user_id=${user}
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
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
    if (target.action === 'refresh') {
      const keys = (list: Reports) => reportInputs(list).map(input => JSON.stringify(input)).sort();
      if (JSON.stringify(keys(required)) !== JSON.stringify(keys(reports))) return false;
    }
  }
  const action = root !== message && target.action === 'create' ? 'add' : target.action;
  const requestId = !promote && action === 'create' ? row.request_id : null;
  await q`insert into app.artifact_view (message_id, conversation_id, artifact_id, action, request_id, report_seqs)
    values (${message},${chat},${root},${action},${requestId},${reports.map(r => r.seq)}::bigint[])
    on conflict (message_id) do nothing`;
  return true;
}

export async function pinArtifact(q: Q, user: string, chat: string, id: string, pinned: boolean) {
  const views = await artifactViews(q,user,chat,id);
  if (!views.some(v => v.messageId === id && v.action === 'create')) throw missing();
  await q`update app.artifact_view set pinned=${pinned} where conversation_id=${chat} and message_id=${id}
    and app_private.conversation_visible(${user},conversation_id)`;
}
