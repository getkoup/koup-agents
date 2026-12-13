import { artifactIntent, type ArtifactView } from '@koup-agents/contracts';
import { z } from 'zod';
import type { Q } from './db.ts';
import { reportHistory } from './report-events.ts';
import { bad, isUuid, isoReq, notFound } from './util.ts';

const missing = () => notFound('This artifact is unavailable in this chat.');

// A message is the durable identity of a view. The server resolves the parent,
// dates and report inputs. Callers cannot post a report number or a layout.
export async function artifactViews(q: Q, user: string, chat: string, message?: string): Promise<ArtifactView[]> {
  const rows = await q`
    with recent as (
      select v.* from app.artifact_view v where v.conversation_id=${chat}
        and (${message ?? null}::uuid is null or v.message_id=${message ?? null})
      order by v.created_at desc, v.message_id desc limit 400
    )
    select v.*, root.pinned as root_pinned from (
      select * from recent union
      select a.* from app.artifact_view a join recent r on a.message_id=r.artifact_id
    ) v join app.artifact_view root on root.message_id=v.artifact_id and root.conversation_id=v.conversation_id
    join app.message m on m.id=v.message_id and m.conversation_id=v.conversation_id
    join app.run r on r.id=m.run_id and r.status='succeeded' and r.card_id=m.card_id
    join app.card c on c.id=r.card_id and c.conversation_id=v.conversation_id and c.acting_user_id=${user}
    where app_private.conversation_visible(${user},v.conversation_id)
      and app_private.card_access_ok(c)
      and (cardinality(v.report_seqs)=0 or (
        app_private.tool_allowed(${user},r.agent_id,'report') and not exists (
          select from unnest(v.report_seqs) s where not exists (
            select from app.run_event e join app.user_client_access u
              on u.client_id::text=e.data->'input'->>'client_id' and u.user_id=${user}
            where e.seq=s and e.run_id=r.id and e.conversation_id=v.conversation_id))))
    order by v.created_at desc, v.message_id desc`;
  const roots = new Set(rows.filter(r => r.action === 'create').map(r => r.message_id));
  return rows.filter(r => roots.has(r.artifact_id)).map(r => ({
    messageId:r.message_id, artifactId:r.artifact_id, action:r.action, pinned:r.root_pinned,
    reportSeqs:r.report_seqs.map(Number), createdAt:isoReq(r.created_at),
  }));
}

type Reports = Awaited<ReturnType<typeof reportHistory>>;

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
  const [preview] = await q<{id:string}[]>`
    select m.id from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id
    join app.card c on c.id=r.card_id and c.conversation_id=m.conversation_id and c.acting_user_id=${user}
    where m.id=${link} and m.conversation_id=${chat} and m.role='assistant' and r.status='succeeded'
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
      and not exists(select from app.artifact_view where message_id=m.id)
      and not exists(select from app.run_event e where e.run_id=r.id and (e.type='route' or
        (e.type='tool.started' and e.data->>'name'='report' and not app_private.tool_allowed(${user},r.agent_id,'report'))))`;
  return { views, previewId:preview?.id };
}

function reportInputs(reports: Reports) {
  return reports.map(({input, period}) => {
    const { name, client_id, level, dimension, entity } = input;
    const statuses = 'statuses' in input && Array.isArray(input.statuses) ? [...input.statuses].sort() : undefined;
    const task_stage = 'task_stage' in input ? input.task_stage : undefined;
    const offset = 'offset' in input ? input.offset : undefined;
    const limit = 'limit' in input ? input.limit : undefined;
    return { name, client_id, ...period, level, dimension, entity, statuses, task_stage, offset, limit };
  });
}

async function sourceView(q: Q, user: string, chat: string, id: string) {
  const source = (await artifactViews(q,user,chat,id)).find(v => v.messageId === id);
  if (!source) throw missing();
  const seq = source.reportSeqs[0];
  const reports = seq ? (await reportHistory(q,user,chat,{seq,forArtifact:true})).filter(r => source.reportSeqs.includes(r.seq)) : [];
  if (reports.length !== source.reportSeqs.length) throw missing();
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
  if (body.clientId && clients.length && !clients.includes(body.clientId)) throw bad('Choose the client for this artifact.');
  if (action === 'refresh' && (!reports.length || reports.some(r => !r.period && r.input.name !== 'creative_uploads'))) {
    throw bad('Refresh needs a connected report with a known scope.');
  }
  const scope = body.clientId ? [body.clientId] : clients;
  const selected = reports.filter(r => r.input.client_id && scope.includes(r.input.client_id));
  const inputs = reportInputs(selected).map((input,i) => ({reportNumber:selected[i]!.seq,...input}));
  const request = action === 'refresh'
    ? 'Read these reports again with the same clients, filters and dates using the report tool. Return a fresh answer. Do not take other actions.'
    : body.content;
  return {
    artifact: { action, sourceId:source.messageId },
    scope, text: inputs.length ? request + '\nSelected report inputs: ' + JSON.stringify(inputs) : request,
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
    select root.input->'artifact' as intent, question.id as request_id, question.content, c.client_id,
      exists(select from app.run_event e where e.run_id=r.id and e.type='route') as routed,
      (select min(e.seq) from app.run_event e where e.run_id=r.id and e.conversation_id=m.conversation_id
        and e.type='tool.started' and e.data->>'name'='report') as first_report
    from app.message m join app.run r on r.id=m.run_id and r.card_id=m.card_id and r.agent_id=m.agent_id
    join app.card c on c.id=r.card_id and c.agent_id=r.agent_id and c.conversation_id=m.conversation_id
    join app.card root on root.id=coalesce(c.root_card_id,c.id) and root.conversation_id=m.conversation_id
    join app.message question on question.id::text=root.input->>'messageId' and question.conversation_id=m.conversation_id
    where m.id=${message} and m.conversation_id=${chat} and m.role='assistant' and trim(m.content) not in ('','(no answer)')
      and r.status='succeeded' and c.status not in ('cancelled','failed') and c.kind in ('question','handoff')
      and root.kind='question' and root.origin='user' and root.acting_user_id=${user} and c.acting_user_id=${user}
      and question.role='user' and question.author_user_id=${user}
      and app_private.conversation_visible(${user},m.conversation_id) and app_private.card_access_ok(c)
      and root.status not in ('cancelled','failed')
    for update of question`;
  if (!row) return false;
  if (row.routed) return promote ? false : undefined;
  const request = intent.safeParse(promote ? {action:'create'} : row.intent);
  if (!request.success || (!promote && artifactIntent(row.content) !== request.data.action)) return false;
  const target = request.data;
  const reports = row.first_report
    ? (await reportHistory(q,user,chat,{seq:Number(row.first_report),forArtifact:true})).filter(r => isUuid(r.input.client_id)) : [];
  if (row.first_report && !reports.length) return false;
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
    const required = prior.reports.filter(r => !row.client_id || row.client_id === r.input.client_id);
    if (prior.reports.length && (!required.length || !reports.length ||
      reports.some(r => !required.some(p => p.input.client_id === r.input.client_id)))) return false;
    if (target.action === 'refresh') {
      const keys = (list: Reports) => reportInputs(list).map(input => JSON.stringify(input)).sort();
      if (!required.length || JSON.stringify(keys(required)) !== JSON.stringify(keys(reports))) return false;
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
