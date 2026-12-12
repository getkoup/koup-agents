import { BOOKING_STATUSES, BOOKING_DIMENSIONS, UPLOAD_DIMENSIONS } from '@koup-agents/contracts';
import { z } from 'zod';
import { bookingOverview, bookingRecords, db, uploadOverview, uploadRecords, withActingUser, type Q } from './db.ts';
import { reportHistory } from './report-events.ts';
import { creativeFilters } from './creative.ts';
import { bad, isUuid, notFound } from './util.ts';
import type { Ctx } from './api/http.ts';

const index = z.coerce.number().int().min(0).max(1_000_000).default(0);
const columns = { offset:index, mode:z.enum(['overview','rows']).default('overview'), key:z.string().max(512).optional(),unlabeled:z.literal('1').optional() };
const options = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('tasks'),dimension:z.enum(UPLOAD_DIMENSIONS).default('stage'),...columns,
    task:z.string().uuid().optional(),fileOffset:index}).strict(),
  z.object({kind:z.literal('bookings'),dimension:z.enum(BOOKING_DIMENSIONS).default('source'),...columns}).strict(),
  z.object({kind:z.literal('ad'),adId:z.string().uuid(),offset:index,from:z.string().optional(),
    to:z.string().optional(),statuses:z.string().optional()}).strict(),
]);

export function workspaceRequest(params: URLSearchParams) {
  const result = options.safeParse(Object.fromEntries(params));
  if (!result.success) throw bad('Invalid report filters.');
  const v = result.data;
  if (v.kind!=='ad' && v.unlabeled) {
    if (v.key!==undefined) throw bad('Choose one group.');
    v.key='';
  }
  if (v.kind!=='ad' && v.mode==='overview' && (v.key!==undefined || v.kind==='tasks' && v.task)) throw bad('Select rows to see records.');
  return v;
}

type Input = ReturnType<typeof workspaceRequest>;
async function authorized(q: Q, user: string, conversation: string, seq: number, client: string, input: Input) {
  const tasks = input.kind==='tasks';
  const detail = input.kind==='ad' || input.mode==='rows';
  const [row] = await q<{agent_id:string}[]>`
    select r.agent_id from app.run_event e join app.run r on r.id=e.run_id
    where e.seq=${seq} and e.conversation_id=${conversation} and r.status='succeeded'
      and app_private.conversation_visible(${user},e.conversation_id)
      and app_private.tool_allowed(${user},r.agent_id,'report')
      and exists(select from app.user_client_access where user_id=${user} and client_id=${client})
      and ${tasks ? q`(app_private.tool_allowed(${user},'meta_manager','report')
                     or app_private.tool_allowed(${user},'creative_head','report'))` :
        q`app_private.connection_complete(${client},'ghl')
          and (not ${detail}::boolean or app_private.tool_allowed(${user},r.agent_id,'query_data'))
          and (${input.kind!=='ad'}::boolean or exists(select from koup_data.clients
               where client_id=${client} and attribution_available))`}`;
  if (!row) throw notFound('This source is unavailable for your current access.');
  return row.agent_id;
}

// A successful, scoped report establishes the client. Request parameters can only
// pick an allowed component or narrow its records. A layout update never grants access.
export async function openWorkspace(c: Ctx) {
  const id = c.params.id, seq = Number(c.params.seq), user = c.user.id;
  if (!isUuid(id) || !Number.isSafeInteger(seq) || seq < 1) throw notFound();
  const v = workspaceRequest(c.url.searchParams);
  const report = (await reportHistory(db(),user,id,{seq})).find(r=>r.seq===seq);
  const clientId = report?.input.client_id;
  if (!report || !isUuid(clientId)) throw notFound('This report is unavailable.');
  const period = report.period;
  if (v.kind==='ad' && !['creative_performance','ad_breakdown'].includes(report.input.name ?? '')) throw notFound();
  return withActingUser(user,[clientId],async tx=>{
    const agent = await authorized(tx,user,id,seq,clientId,v);
    const scope = {clientId,offset:v.offset,limit:10};
    async function load() {
      if (v.kind==='tasks') {
        const a = {...scope,agent,dimension:v.dimension};
        if (v.mode==='overview') return uploadOverview(tx,a);
        return uploadRecords(tx,{...a,key:v.key,task:v.task,fileOffset:v.fileOffset});
      }
      if (!period) throw bad('The original dates are unavailable. Ask for a booking report with dates.');
      if (v.kind==='ad') {
        const params = new URLSearchParams();
        if (v.from) params.set('from',v.from);
        if (v.to) params.set('to',v.to);
        if (v.statuses) params.set('statuses',v.statuses);
        const filters = creativeFilters(params,report!.input,period);
        return bookingRecords(tx,{...scope,from:filters.from,to:filters.to,dimension:'source',
          ad:{adId:v.adId,statuses:filters.statuses ?? BOOKING_STATUSES}});
      }
      const a = {...scope,...period,dimension:v.dimension};
      return v.mode==='overview' ? bookingOverview(tx,a) : bookingRecords(tx,{...a,key:v.key});
    }
    const result = await load().catch((error:unknown)=>{
      if (error instanceof Error && error.message.startsWith('ACCESS_DENIED:')) throw notFound('Agent 1 reporting is unavailable.');
      throw error;
    });
    if (!result) throw notFound('The required source is unavailable.');
    await authorized(tx,user,id,seq,clientId,v);
    return result;
  });
}
