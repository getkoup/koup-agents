import { BOOKING_STATUSES, reportPeriod } from '@koup-agents/contracts';
import { z } from 'zod';
import { db, withActingUser, creativeReport, MetaSpendError } from './db.ts';
import { reportHistory } from './report-events.ts';
import { bad, HttpError, isUuid, notFound } from './util.ts';
import type { Ctx } from './api/http.ts';

const options = z.object({
  from: z.string().optional(), to: z.string().optional(),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  statuses: z.string().transform(value => value.split(',')).pipe(z.array(z.enum(BOOKING_STATUSES)).min(1).max(6)).optional(),
}).strict();
const saved = z.object({
  client_id: z.string().uuid(), from: z.string().optional(), to: z.string().optional(),
  statuses: z.array(z.enum(BOOKING_STATUSES)).min(1).max(6).optional(),
});

export function creativeFilters(params: URLSearchParams, input: unknown, resolved?: {from:string;to:string}) {
  const query = options.safeParse(Object.fromEntries(params));
  if (!query.success) throw bad('Invalid creative report filters.');
  const original = saved.safeParse(input);
  if (!original.success) throw notFound();
  const { from, to, statuses, offset } = query.data;
  const period = reportPeriod(from ?? resolved?.from ?? original.data.from, to ?? resolved?.to ?? original.data.to ?? '');
  if (typeof period === 'string') throw bad('Choose a valid period of 1 to 92 days.');
  return { clientId: original.data.client_id, ...period, statuses: statuses ?? original.data.statuses, offset, limit: 250 };
}

// Bind the report to a real event in the caller's conversation. Browser filters can
// narrow statuses and change the period, never select an arbitrary client or agent.
export async function openCreatives(c: Ctx) {
  const id = c.params.id;
  const seq = Number(c.params.seq);
  if (!isUuid(id) || !Number.isSafeInteger(seq) || seq < 1) throw notFound();
  const q = db();
  const reports = await reportHistory(q,c.user.id,id,{seq});
  const event = reports.find(r => r.seq === seq);
  if (!event || !['ad_breakdown','creative_performance'].includes(event.input.name ?? '')) throw notFound('This report is unavailable.');
  if (!event.period) throw bad('The original report dates could not be recovered. Ask for a new report with explicit dates.');
  const args = creativeFilters(c.url.searchParams, event.input, event.period);
  const report = await withActingUser(c.user.id, [args.clientId], async tx => {
    const result = await creativeReport(tx, args).catch(error => {
      if (error instanceof MetaSpendError) throw new HttpError('invalid', error.message, {cause:error});
      throw error;
    });
    // A settings change may have revoked access while reading from the foreign tables.
    const [stillAllowed] = await tx`select 1 from app.run_event e join app.run r on r.id=e.run_id
      where e.seq=${seq} and e.conversation_id=${id}
        and app_private.conversation_visible(${c.user.id},e.conversation_id)
        and app_private.tool_allowed(${c.user.id},r.agent_id,'report')
        and exists(select from app.user_client_access where user_id=${c.user.id} and client_id=${args.clientId})`;
    return stillAllowed ? result : null;
  });
  if (!report) throw notFound('This report is unavailable.');
  return report;
}
