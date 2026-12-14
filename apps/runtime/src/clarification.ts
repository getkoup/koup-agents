import { BOOKING_DIMENSIONS, CALCULATION_NAME_MAX, UPLOAD_DIMENSIONS } from '@koup-agents/contracts';
import { z } from 'zod';
import type { reportHistory } from './report-events.ts';

// Follow-up regexes, report re-resolution and session resume were removed in W2 (build plan 3.4):
// every chat run now gets the access-checked conversation with evidence footers as prefill.

export interface Clarification {
  request: string;
  previousPeriod?: { from: string; to: string };
}

type Report = Awaited<ReturnType<typeof reportHistory>>[number];
const filters = z.object({
  client_id:z.string().uuid(), name:z.string(),
  level:z.enum(['campaign','ad_set','ad']).optional(),
  entity:z.enum(['campaign','ad_set','ad','contact','lead']).optional(),
  dimension:z.enum([...BOOKING_DIMENSIONS,...UPLOAD_DIMENSIONS]).optional(),
  task_stage:z.enum(['in_queue','need_attention','uploaded','production','untracked','all']).optional(),
  stale_days:z.number().int().min(1).max(365).optional(),
  limit:z.number().int().min(1).max(50).optional(),
  offset:z.number().int().min(0).max(1_000_000).optional(),
  // A pinned reference only. The reader re-resolves and rechecks it.
  calculation_name:z.string().min(2).max(CALCULATION_NAME_MAX).optional(),
  calculation_source:z.enum(['agency','client']).optional(),
  calculation_version:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
});

// Deliver only registry parameters. Never include tool previews, raw contact
// values, parent card data or an unresolved period that would default to today.
export function reportReference({seq,input,period}: Report) {
  if (!period && input.name !== 'creative_uploads' && input.name !== 'stuck_opportunities') return;
  const parsed = filters.safeParse(input);
  if (!parsed.success || !Number.isSafeInteger(seq) || seq < 1) return;
  return { reportNumber:seq, ...parsed.data, ...period, ...(input.statuses ? {statuses:input.statuses} : {}) };
}

export function recentReports(reports: Report[]) {
  const references = [];
  for (let i=reports.length-1;i>=0 && references.length<5;i--) {
    const reference = reportReference(reports[i]!);
    if (reference) references.push(reference);
  }
  return references;
}
