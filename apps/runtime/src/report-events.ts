import { BOOKING_STATUSES, calculationName, GHL_REPORTS, isTimeZone, matchingToolCalls, previousBookingPeriod, reportPeriod } from '@koup-agents/contracts';
import { z } from 'zod';
import type { Q } from './db.ts';

type Dates = { from: string; to: string };
type Period = Dates & { timezone?: string; compare?: Dates };
const statusFilter = z.array(z.enum(BOOKING_STATUSES)).min(1).max(6);
type ReportInput = {
  entity?: string; level?: string; statuses?: unknown; dimension?: string; update_of?: number;
  name?: string; client_id?: string; from?: string; to?: string; stale_days?: number;
  compare?: 'previous_period' | Dates; timezone?: string;
  task_stage?: string; limit?: number; offset?: number;
  calculation_name?: string; calculation_source?: string; calculation_version?: number;
};
// Aggregate reports can be repeated without becoming keys to other record endpoints.
const summaryReports = new Set(['performance_review','booking_counts','square_payments','speed_to_lead','appointment_outcomes','stuck_opportunities']);
// A bounded multi-source review of one to seven days. Chat context only: it is
// never saved as an artifact view or repeated as a detail record source.
const REVIEW = 'performance_review';
const REVIEW_MAX_DAYS = 7;
const reviewKeys = new Set(['name','client_id','from','to','timezone']);
const detailReports = new Set(['lead_sources','lead_quality','record_list','creative_uploads','booking_breakdown','client_summary','ad_breakdown','creative_performance']);
// A named calculation reference is valid only as the exact pinned revision on
// explicit dates. It never carries a rule, so the reader re-resolves it.
const calculationKeys = new Set(['name','client_id','from','to','calculation_name','calculation_source','calculation_version']);
function calculationPin(input: ReportInput, period?: Period) {
  const { client_id, from, to, calculation_name:name, calculation_source:source, calculation_version:version } = input;
  if (Object.keys(input).some(key => !calculationKeys.has(key)) || typeof client_id !== 'string' ||
      typeof name !== 'string' || calculationName(name) !== name || (source !== 'agency' && source !== 'client') ||
      !Number.isSafeInteger(version) || version! < 1 || !period || period.from !== from || period.to !== to) return;
  return { name:'calculation', client_id, from, to, calculation_name:name, calculation_source:source, calculation_version:version };
}
type Event = {
  seq: string; run_id: string; type: string; allowed: boolean;
  data: { name?: string; toolCallId?: string | null; input?: ReportInput; isError?: boolean; ambiguous?: boolean;
    reportPeriod?: Period; outputPreview?: string };
};

function validated(from: unknown, to: unknown): Dates | undefined {
  if (typeof to !== 'string' || (from !== undefined && typeof from !== 'string')) return;
  const p = reportPeriod(from, to);
  return typeof p === 'string' ? undefined : p;
}

// The same absolute dates describe different appointment cohorts across zones.
// Require both resolved bounds and a named clock for a repeatable booking read.
function bookingPeriod(from: unknown, to: unknown, timezone: unknown, compare?: Dates): Period | undefined {
  if (typeof from !== 'string' || typeof timezone !== 'string' || timezone.length > 64 || !isTimeZone(timezone)) return;
  const period = validated(from, to);
  if (!period) return;
  if (compare === undefined) return {...period, timezone};
  const dates = typeof compare?.from === 'string' && validated(compare.from,compare.to);
  if (dates) return {...period, timezone, compare:dates};
}

// Both windows, a named clock and the automatic equal previous period are
// required. A review never has a single-window or custom-baseline form.
function reviewPeriod(from: unknown, to: unknown, timezone: unknown, compare?: Dates): Period | undefined {
  if (!compare) return;
  const period = bookingPeriod(from,to,timezone,compare);
  if (!period?.compare) return;
  const days = (Date.parse(period.to) - Date.parse(period.from)) / 86_400_000 + 1;
  const previous = previousBookingPeriod(period);
  if (days < 1 || days > REVIEW_MAX_DAYS || !previous ||
      previous.from !== period.compare.from || previous.to !== period.compare.to) return;
  return period;
}

// Only the authorized review inputs, consistent with the delivered windows.
// No dates means the default single day. A single bound is that one day.
function matchesReviewRequest(input: ReportInput, period: Period) {
  if (Object.keys(input).some(key => !reviewKeys.has(key)) || typeof input.client_id !== 'string') return false;
  if (input.timezone !== undefined && (typeof input.timezone !== 'string' ||
      input.timezone.toLowerCase() !== period.timezone?.toLowerCase())) return false;
  for (const bound of [input.from, input.to]) if (bound !== undefined && typeof bound !== 'string') return false;
  if (input.from === undefined && input.to === undefined) return period.from === period.to;
  return (input.from ?? input.to) === period.from && (input.to ?? input.from) === period.to;
}

const samePeriod = (a: Period, b: Period) => a.from === b.from && a.to === b.to &&
  a.timezone === b.timezone && a.compare?.from === b.compare?.from && a.compare?.to === b.compare?.to;

// Never turn a damaged comparison into a single-window reference or supply
// missing dates from the request. Both windows must come from the result.
function matchesBookingRequest(input: ReportInput, period: Period) {
  if (input.compare === undefined) return period.compare === undefined;
  const expected = input.compare === 'previous_period' ? previousBookingPeriod(period) : input.compare;
  if (!expected || !period.compare || expected.from !== period.compare.from || expected.to !== period.compare.to) return false;
  if (input.timezone !== undefined && (typeof input.timezone !== 'string' ||
      input.timezone.toLowerCase() !== period.timezone?.toLowerCase())) return false;
  if (input.from === undefined && input.to === undefined) return period.from === period.to;
  return (input.from ?? input.to) === period.from && (input.to ?? input.from) === period.to;
}

// Capture the resolved dates before the output is reduced to a 500-character preview.
export function resolvedPeriod(text: string, booking: boolean | 'review' = false): Period | undefined {
  try {
    const outer = JSON.parse(text);
    const value = typeof outer?.result === 'string' ? JSON.parse(outer.result) : outer?.result ?? outer;
    if (booking === 'review') return reviewPeriod(value?.from,value?.to,value?.timezone,value?.compare);
    return booking ? bookingPeriod(value?.from,value?.to,value?.timezone,value?.compare) : validated(value?.from, value?.to);
  } catch {
    // Hermes can truncate a report before it reaches the dispatcher. Decode only
    // a bounded prefix of the optional string wrapper and anchor to known headers.
    let prefix = text.slice(0, 2048);
    const wrapped = prefix.match(/^\s*\{\s*"result"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (wrapped) {
      try { prefix = JSON.parse('"' + wrapped[1]!.replace(/\\u[0-9a-f]{0,3}$/i, '') + '"'); }
      catch { return; }
    }
    if (booking) {
      const clock = prefix.match(/^\s*\{\s*"from"\s*:\s*"([0-9-]+)"\s*,\s*"to"\s*:\s*"([0-9-]+)"\s*,\s*"timezone"\s*:\s*"([^"]{1,64})"/);
      if (!clock) return;
      const rest = prefix.slice(clock[0].length);
      const baseline = rest.match(/^\s*,\s*"compare"\s*:\s*\{\s*"from"\s*:\s*"([0-9-]+)"\s*,\s*"to"\s*:\s*"([0-9-]+)"\s*\}/);
      if (!baseline && /^\s*,\s*"compare"/.test(rest)) return;
      if (booking === 'review') return baseline ? reviewPeriod(clock[1],clock[2],clock[3],{from:baseline[1]!,to:baseline[2]!}) : undefined;
      return bookingPeriod(clock[1],clock[2],clock[3],baseline ? {from:baseline[1]!,to:baseline[2]!} : undefined);
    }
    const range = prefix.match(/^\s*\{\s*"from"\s*:\s*"([0-9-]+)"\s*,\s*"to"\s*:\s*"([0-9-]+)"/);
    if (range) return validated(range[1],range[2]);
    const header = prefix.match(/^\s*\{\s*(?:"level"\s*:\s*"(?:ad|ad_set|campaign)"|"client"\s*:\s*"(?:[^"\\]|\\.)*")\s*,\s*"from"\s*:\s*"([0-9-]+)"\s*,\s*"to"\s*:\s*"([0-9-]+)"/);
    return header ? validated(header[1],header[2]) : undefined;
  }
}

// Reviews are chat references. Calculation pins are narrower still: only an
// explicit follow-up lookup can carry one, never coaching or a saved artifact.
export function completedReports(events: Event[], forContext = false, chatReference = false, calculations = false) {
  const reports: { seq: number; input: ReportInput; period?: Period }[] = [];
  const active = new Map<string, { name: string; toolCallId?: string | null; event: Event; ambiguous: boolean }[]>();
  for (const event of events) {
    const name = event.data.name ?? 'report';
    if (name !== 'report' && name !== 'booking_counts') continue;
    const calls = active.get(event.run_id) ?? [];
    if (event.type === 'tool.started') {
      calls.push({ name, toolCallId: event.data.toolCallId, event, ambiguous: false });
      active.set(event.run_id, calls);
      continue;
    }
    if (event.type !== 'tool.completed') continue;
    const matches = matchingToolCalls(calls, name, event.data.toolCallId);
    const call = matches[0];
    if (!call) continue;
    if (matches.length > 1) for (const candidate of matches) candidate.ambiguous = true;
    calls.splice(calls.indexOf(call), 1);
    if (call.ambiguous) continue;
    const start = call.event;
    const input = name === 'booking_counts'
      ? { name, client_id:start.data.input?.client_id } : start.data.input;
    if (!start.allowed || event.data.isError !== false || event.data.ambiguous || !input?.name) continue;
    if (input.name === 'calculation') {
      if (!forContext || !chatReference || !calculations) continue;
      const result = event.data.reportPeriod;
      const recorded = typeof result?.from === 'string' && result.timezone === undefined && result.compare === undefined
        ? validated(result.from, result.to) : undefined;
      if (result !== undefined && !recorded) continue;
      const previewed = resolvedPeriod(event.data.outputPreview ?? '');
      if (recorded && previewed && !samePeriod(recorded, previewed)) continue;
      const pin = calculationPin(input, recorded ?? previewed);
      if (pin) reports.push({ seq:Number(start.seq), input:pin, period:{from:pin.from!, to:pin.to!} });
      continue;
    }
    if (input.calculation_name !== undefined || input.calculation_source !== undefined || input.calculation_version !== undefined) continue;
    if (!detailReports.has(input.name) && !(forContext && summaryReports.has(input.name))) continue;
    if (input.stale_days !== undefined && (input.name !== 'stuck_opportunities' ||
        !Number.isInteger(input.stale_days) || input.stale_days < 1 || input.stale_days > 365)) continue;
    if (input.statuses !== undefined && (!['ad_breakdown','creative_performance'].includes(input.name) ||
        !statusFilter.safeParse(input.statuses).success)) continue;
    const result = event.data.reportPeriod;
    if (input.name === REVIEW) {
      // Chat references only, from the delivered result. Never reconstruct a
      // window from the request or accept metadata the preview contradicts.
      if (!forContext || !chatReference) continue;
      const recorded = result === undefined ? undefined : reviewPeriod(result?.from,result?.to,result?.timezone,result?.compare);
      if (result !== undefined && !recorded) continue;
      const previewed = resolvedPeriod(event.data.outputPreview ?? '','review');
      if (recorded && previewed && !samePeriod(recorded,previewed)) continue;
      const period = recorded ?? previewed;
      if (period && matchesReviewRequest(input,period)) reports.push({seq:Number(start.seq), input:{name:REVIEW,client_id:input.client_id}, period});
      continue;
    }
    if (input.name === 'booking_counts') {
      const period = bookingPeriod(result?.from,result?.to,result?.timezone,result?.compare)
        ?? resolvedPeriod(event.data.outputPreview ?? '',true);
      if (period && matchesBookingRequest(input,period)) reports.push({seq:Number(start.seq), input:{name:input.name,client_id:input.client_id}, period});
      continue;
    }
    const snapshot = input.name === 'creative_uploads' || input.name === 'stuck_opportunities';
    const period = snapshot ? undefined : validated(result?.from, result?.to) ?? resolvedPeriod(event.data.outputPreview ?? '') ?? validated(input.from, input.to);
    // The model must repeat default filters too. A revision with just update_of
    // has no implicit access to the earlier query or its resolved defaults.
    const effective = forContext && ['ad_breakdown','creative_performance'].includes(input.name)
      ? { ...input, level:input.level ?? 'ad', statuses:input.statuses ?? [...BOOKING_STATUSES] }
      : input;
    reports.push({ seq: Number(start.seq), input:effective, period });
  }
  return reports;
}

// Report grants can change independently of conversation access. Check all
// references together, including the additional grants used by connected reads.
export async function permittedReports(q: Q, user: string, chat: string, seqs: number[], recipient?: string, repeatFor?: string | null) {
  const allowed = new Map<number,string>();
  if (!seqs.length) return allowed;
  const rows = await q<{seq:string;run_id:string}[]>`
    select e.seq,e.run_id from app.run_event e join app.run r on r.id=e.run_id
    join app.user_client_access u on u.user_id=${user}
      and (u.client_id::text=e.data->'input'->>'client_id' or u.client_id=${repeatFor ?? null}::uuid)
    where e.seq=any(${seqs}::bigint[]) and e.conversation_id=${chat} and e.type='tool.started'
      -- Any agent may have read the report itself: Mira calls report too (W3).
      and e.data->>'name' in ('report','booking_counts')
      and app_private.tool_allowed(${user},r.agent_id,e.data->>'name')
      -- The author's own grant (above) covers a recipient that is the author,
      -- as in app_private.evidence_allowed.
      and (${recipient ?? null}::text is null or ${recipient ?? null}::text=r.agent_id or case
        when ${recipient ?? null}::text='mother' then app_private.tool_allowed(${user},'mother',
          case when e.data->>'name'='booking_counts' or e.data->'input'->>'name'='booking_counts' then 'booking_counts' else 'ask_specialist' end)
          and (e.data->'input'->'compare' is null or app_private.tool_allowed(${user},'mother','ask_specialist'))
        else app_private.tool_allowed(${user},${recipient ?? null},'report') and
          (e.data->'input'->>'name' is distinct from 'record_list' or app_private.tool_allowed(${user},${recipient ?? null},'query_data')) end)
      and (e.data->'input'->>'name' is distinct from 'lead_quality' or app_private.connection_complete(u.client_id,'meta'))
      and case
        when e.data->>'name'='booking_counts' then app_private.connection_complete(u.client_id,'ghl')
        -- These calculations allow partial coverage. A missing sync is not a
        -- revocation, but an explicit source or account switch is.
        when e.data->'input'->>'name' in ('ad_breakdown','creative_performance','client_summary','performance_review') then
          not exists(select from app.source_connection where platform in ('meta','ghl') and not enabled)
          and not exists(select from app_private.connection_inventory i where i.client_id=u.client_id
            and i.platform in ('meta','ghl') and not i.linked)
        when e.data->'input'->>'name'='square_payments' then app_private.square_report_allowed(u.client_id)
        -- Only while the exact pinned revision is still effective for this client.
        when e.data->'input'->>'name'='calculation' then ${repeatFor ?? null}::uuid is null
          and app_private.calculation_reference_allowed(u.client_id,e.data->'input',e.created_at)
        when e.data->'input'->>'name'='record_list' then app_private.tool_allowed(${user},r.agent_id,'query_data')
          and app_private.connection_complete(u.client_id,
            case when e.data->'input'->>'entity'='contact' then 'ghl' else 'meta' end)
        when e.data->'input'->>'name'=any(${GHL_REPORTS}::text[]) then app_private.connection_complete(u.client_id,'ghl')
        when e.data->'input'->>'name'='creative_uploads' then app_private.artifact_upload_allowed(${user},r.agent_id,u.client_id)
        else true end
    -- For a repeat, both distinct client grants must pass the same source checks.
    group by e.seq,e.run_id having count(*)=${repeatFor ? 2 : 1}`;
  for (const row of rows) allowed.set(Number(row.seq),row.run_id);
  return allowed;
}

export const REPORT_RUN_LIMIT = 12;
type HistorySelection = {seq:number; forArtifact?:true} | {runs:string[]; calculations?:true};
// Read one report run, a board batch, or recent runs for a clarification.
// Never correlate calls across runs, cards or conversations.
export async function reportHistory(q: Q, user: string, conversation: string, selection: HistorySelection) {
  const seq = 'seq' in selection ? selection.seq : null;
  const runs = 'runs' in selection ? selection.runs : [];
  // Each accepted answer contains at most 1,000 report calls. Keep the board
  // batch bounded without letting a large answer displace a sibling's events.
  const eventLimit = 2000 * Math.max(1, Math.min(runs.length, REPORT_RUN_LIMIT));
  const events = await q<Event[]>`
    with candidates as (
      select r.id, r.agent_id, k.id as card_id, k.client_id, k.client_scope
      from app.run r join app.card k on k.id=r.card_id and k.agent_id=r.agent_id
      where k.conversation_id=${conversation} and k.acting_user_id=${user}
        and app_private.conversation_visible(${user},k.conversation_id)
        and (app_private.tool_allowed(${user},r.agent_id,'report') or app_private.tool_allowed(${user},r.agent_id,'booking_counts'))
        and r.status='succeeded' and ((${seq}::bigint is not null and r.id=(
            select run_id from app.run_event where seq=${seq} and conversation_id=${conversation}))
          or r.id=any(${runs}::uuid[]))
      order by r.started_at desc,r.id desc limit ${REPORT_RUN_LIMIT}
    )
    select e.seq,e.type,e.run_id,e.data,
      ((k.client_id is null or k.client_id::text=e.data->'input'->>'client_id')
       and (k.client_scope is null or e.data->'input'->>'client_id'=any(k.client_scope::text[]))) as allowed
    from candidates k join app.run_event e on e.run_id=k.id
    where e.conversation_id=${conversation} and e.type in ('tool.started','tool.completed')
      and e.data->>'name' in ('report','booking_counts')
      and app_private.tool_allowed(${user},k.agent_id,e.data->>'name')
      and (e.card_id is null or e.card_id=k.card_id)
    order by e.seq limit ${eventLimit}`;
  const chat = 'runs' in selection;
  return completedReports(events, chat || selection.forArtifact === true, chat, chat && selection.calculations === true);
}
