import { z } from 'zod/v4';
import { resultGaps } from './gaps';
import { metaReportScope } from '@koup-agents/db';
import { GHL_REPORTS, isTimeZone } from '@koup-agents/contracts';
import { VIEW_BY_NAME, VIEWS } from './catalog';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { squarePayments } from './square';
import { calculationRules, usable } from './calculation';
import type { TOOL_SPECS } from './schemas';

const grants = z.object({ report:z.boolean(), query:z.boolean(), uploads:z.boolean() });
type Access = z.infer<typeof grants>;
type Coverage = Awaited<ReturnType<typeof sourceCoverage>>;

const reports = {
  booking_counts: 'Distinct non-deleted GHL creations by local day, all statuses. Remaining equals created minus those now cancelled. Deletions separate. Pass client_id, optional IANA timezone and dates. One date selects one day. Omit both for yesterday. State the returned zone and any fallback. For changes only, compare accepts "previous_period" (equal preceding days) or explicit {from,to} on the same clock.',
  client_summary: 'Pass explicit from/to, otherwise 7 days ending data_as_of. Daily goals and previous equal period. Where available, Meta spend and leads on account days, GHL creations excluding cancellations and deletions on UTC operational days, not client-local days. Null is unknown.',
  performance_review: 'Bounded review for "how did the client do". Pass client_id, optional from/to (1–7 local days, one date selects that day, omit both for yesterday) and an optional IANA timezone. Returns the booking clock, the equal preceding period and sections bookings (booking_counts totals, baseline and changes), meta (spend and reported leads by ad account day) and sales (speed_to_lead by UTC contact day). Unavailable sections say so. Observations only, never cause. Further reports are an opt-in investigation.',
  booking_breakdown: 'UTC creations excluding cancellations and deletions. One dimension (source, day, status or service). dm, dmValue and dmMissing are period totals for DM, DM lead or direct message labels. With day, each groups[] UTC day carries its own. Absent days are unobserved. dmValue is expected USD from structured prices. dmMissing counts DM bookings without one.',
  ad_breakdown: 'Meta spend and reported leads by level (campaign, ad_set or ad, default ad). Optional booking statuses, default all six. Check attributionAvailable for exact bookings, unmatched, unpriced and expected booking ROAS. Exact is Platform\'s stored winning match. Other-channel conflict, first touch and full evidence cannot be checked.',
  creative_performance: 'Meta ad-level performance. Same days, statuses and attribution limits as ad_breakdown.',
  square_payments: 'Client and dates only. Completed payments less completed refunds by currency on location-local creation days. No ad or booking link.',
  record_list: 'Requires one entity from',
  creative_uploads: 'Agent 1 task and upload snapshot. Omit dates. Group by stage, variation or offer.',
  speed_to_lead: 'Aggregate follow-up timing for GHL contacts by UTC creation day. Pass explicit from/to. contacted, within_5m, within_1h and median_minutes count any synced outbound activity, automation included. human.* is a staff timing proxy: outbound source app with a masked staff user, never proof a person sent it. human.contacted counts contacts, never employees or messages. The note gives exclusions and UTC search bounds without guaranteeing coverage. No eligible contacts means performance is unavailable. never_contacted means no outgoing activity observed in that window, with sync unknown. Cannot show receipt, reading or a booking effect.',
  appointment_outcomes: 'GHL statuses by scheduled start, including cancellations and excluding deletions.',
  stuck_opportunities: 'Open GHL deals by stale_days (default 7) at data_as_of. Deal value cannot prove collection.',
  lead_quality: 'Form area answers, city coverage and masked inbound sample. Requires complete Meta and GHL connections.',
  lead_sources: 'Contact creations and non-cancelled bookings by contact source, distinct from the booking label.',
  calculation: 'Approved named calculations listed in calculations. Only on explicit request. Pass client_id, explicit from/to and the exact name, source and version. A changed revision is refused. Official metrics stay in the standard reports.',
} satisfies Record<typeof TOOL_SPECS.report.schema.shape.name.options[number],string>;

async function sourceCoverage(tx: Tx, client_id: string, report: boolean) {
  const scope = await metaReportScope(tx,client_id);
  if (!scope) throw new ToolError('NOT_FOUND','Client unavailable.');
  const info = await callFn(tx,'client_info',{client_id});
  // Only a uniform, recognized location clock identifies a client day. Leave
  // requested zones and fallbacks to the booking report itself.
  const [clock] = report && scope.sources.ghlComplete ? await tx<{zone:string; yesterday:string}[]>`
    select z.name as zone, to_char((statement_timestamp() at time zone z.name)::date-1,'YYYY-MM-DD') as yesterday
    from koup_data.booking_clocks b join pg_catalog.pg_timezone_names z on lower(z.name)=lower(b.timezone)
    where b.client_id=${client_id} and (z.name='UTC' or
      (z.name like '%/%' and z.name not like 'posix/%' and z.name not like 'right/%')) limit 1` : [];
  return {
    client_id, timezone:scope.timezone.length <= 64 && isTimeZone(scope.timezone) ? scope.timezone : null,
    clientTimezone:clock?.zone ?? null, clientYesterday:clock?.yesterday ?? null,
    data_as_of:z.iso.date().nullable().catch(null).parse(info.data_as_of),
    periodChecked:false, ghlSync:'unverified', copyAsOf:null,
    ...scope.sources, warning:scope.warning,
    square:report ? await squarePayments(tx,client_id) : undefined,
  };
}

async function permittedReports(tx: Tx, access: Access, coverage?: Coverage) {
  if (!access.report) return {};
  const ghl = !coverage || coverage.ghlComplete;
  const meta = !coverage || coverage.metaConnectionsComplete;
  const spend = !coverage || coverage.visibleMetaAccounts > 0;
  const entities = [
    ...(ghl ? ['contact (UTC daily creations)'] : []),
    ...(meta ? ['lead (UTC daily form submissions)','campaign','ad_set','ad'] : []),
  ];
  const permitted = Object.entries(reports).filter(([name]) => {
    if (name === 'calculation') return false; // offered with its discovered names only
    if (name === 'creative_uploads') return access.uploads;
    if (name === 'record_list') return access.query && entities.length > 0;
    if (name === 'square_payments') return !coverage || coverage.square?.status === 'assigned' || coverage.square?.status === 'partial';
    if (name === 'ad_breakdown' || name === 'creative_performance') return spend;
    if (name === 'client_summary' || name === 'performance_review') return spend || ghl;
    if (name === 'lead_quality' && !meta) return false;
    return !GHL_REPORTS.includes(name) || ghl;
  });
  const offered = Object.fromEntries(permitted);
  if (coverage && !spend && !ghl) {
    // With daily facts unavailable, client_summary still uses the configured
    // goal. Check only its presence, leaving the value to the dated report.
    const [goal] = await tx`select 1 from koup_data.clients
      where client_id=${coverage.client_id} and daily_booking_goal is not null`;
    if (goal) offered.client_summary = 'Daily booking goal only. Actual bookings, Meta spend and leads are unavailable.';
  }
  if (offered.record_list) offered.record_list += ' ' + entities.join(', ') + '.';
  return offered;
}

// Names, scope and version of approved effective calculations whose source
// this client can currently read. Never the rule, author or history.
async function discoverCalculations(tx: Tx, coverage: Coverage) {
  const square = coverage.square?.status === 'assigned' || coverage.square?.status === 'partial';
  const meta = coverage.visibleMetaAccounts > 0 && coverage.metaConnectionsComplete;
  return usable(await calculationRules(tx,coverage.client_id)).filter(({rule}) =>
    rule.metric === 'collections' ? square : rule.metric === 'booking_value' ? coverage.ghlComplete
      : 'statuses' in rule ? coverage.attributionAvailable : meta,
  ).map(({name,source,version}) => ({name,source,version}));
}

// Only inspect scoped connection metadata. Raw ad views include connectors
// beyond Windsor. A partial GHL mapping cannot be distinguished from no
// visible locations here, so offer only confirmed scopes, without sampling.
async function describeViews(tx: Tx, client_id?: string, view?: string) {
  if (view !== undefined && !VIEW_BY_NAME.has(view)) throw new ToolError('INVALID','Unknown view.');
  const [available] = client_id ? await tx<{roster:boolean; ads:boolean; ghl:boolean; attribution:boolean}[]>`
    select true as roster, ghl_complete as ghl, attribution_available as attribution,
      exists(select from koup_data.source_accounts where client_id=${client_id}) as ads
    from koup_data.clients where client_id=${client_id}` : [];
  if (client_id && !available) throw new ToolError('NOT_FOUND','Client unavailable.');
  const views = VIEWS.filter(v => (!available || available[v.source]) && (!view || v.name === view));
  if (view && !views.length) throw new ToolError('NOT_FOUND','View source unavailable or incomplete for this client.');
  return {
    queryGuide:'Repeat describe_data with client_id and view for typed columns. Query one view at a time, no joins. Filter client_id with eq. date_range requires date_added between [from,to] spanning at most 92 days. Prefer bounded aggregates. count(column) counts distinct values. Limit 500 rows.',
    relationships:{
      scope:'Use internal IDs within one client. Never infer links from names, labels or masked text.',
      ...(!available || available.ads ? {ads:'campaigns.source_account_id → source_accounts.id, ad_sets.campaign_id → campaigns.id, ads.ad_set_id → ad_sets.id. Keep account and parent IDs consistent.'} : {}),
      ...(!available || available.ghl ? {ghl:'appointments.contact_id and opportunities.contact_id refer to contacts.id. messages.contact_key corresponds to contacts.contact_key, a hashed external key with no cross-location identity guarantee.'} : {}),
      ...(!available || available.attribution ? {attribution:'attribution.appointment_id refers to appointments.id within the same client and contact_id. Raw matches alone cannot establish exact Meta credit. Other-channel conflict, first touch and evidence text are not exposed.'} : {}),
    },
    views:views.map(v => ({name:v.name, description:v.description, requires:v.requires,
      ...(view ? {columns:v.columns.map(({name,type,description}) => ({name,type,description}))} : {})})),
  };
}

export async function describeData(tx: Tx, args: {client_id?: string; view?: string}) {
  const access = grants.parse(await callFn(tx,'report_access',{client_id:args.client_id}));
  if (args.view !== undefined && !access.query) throw new ToolError('ACCESS_DENIED','Query access required for view schemas.');
  if (!access.query && !access.report) return {access, reports:{}, views:[], sources:{}};

  const query = access.query ? await describeViews(tx,args.client_id,args.view) : {views:[]};
  if (args.view) return {access, client_id:args.client_id, ...query};

  const coverage = args.client_id ? await sourceCoverage(tx,args.client_id,access.report) : undefined;
  const offered: Record<string,string> = await permittedReports(tx,access,coverage);
  const calculations = access.report && coverage ? await discoverCalculations(tx,coverage) : [];
  if (calculations.length) offered.calculation = reports.calculation;
  return {
    access,
    scope:coverage ? 'Use only this client. Recheck access for every follow-up.'
      : 'Potential options only. Resolve an authorized client_id from context or resolve_client if granted. Clarify ambiguous names and repeat describe_data with client_id.',
    reports:offered,
    ...(calculations.length ? {calculations} : {}),
    ...(access.report ? {reportGuide:'Prefer an enabled report. Supply name and client_id. For a requested period pass both from and to (inclusive YYYY-MM-DD, 1–92 days). Most dated reports default to 7 days ending data_as_of or UTC yesterday if absent. Never silently substitute that cutoff for yesterday. Compare like dates, clocks and statuses. Changes alone cannot establish cause.'} : {}),
    coverage,
    ...(coverage && resultGaps({ coverage }).length ? { gaps: resultGaps({ coverage }) } : {}),
    sources:{
      windsor:coverage?.visibleMetaAccounts === 0 ? 'No enabled Windsor Meta spend account. Other connectors cannot verify spend or reported leads.'
        : 'Meta spend and reported_leads use account days. One counter per row (DM conversations, website leads or instant forms). Form sync cannot certify spend. metaSync and metaComplete here check connections and timestamps only. Verify end-day coverage on a dated result.',
      ghl:!coverage || coverage.ghlComplete
        ? 'GHL appointments. Connections cannot prove sync, copy age or full history. DM labels and new status cannot establish first-time bookings. Clarify the definition and require stable identity and verified history. Offer observed DM counts separately. Service may be known even when a booking is unpriced. Only structured prices contribute to expected USD value. Count unpriced bookings separately and keep collections distinct. Vehicle or model, deposit notes and parse-failure details are unavailable.'
        : 'GHL locations missing or incomplete. Full booking totals and first-time history unavailable.',
      koup:'timezone is the agency clock for attributed booking creation. clientTimezone and clientYesterday need report access and one verified GHL clock. data_as_of is the global ad cutoff. Missing coverage or an unobserved local cohort is unknown. A measured subset can be zero.',
      ...(access.report && (!coverage || coverage.attributionAvailable) ? {attribution:'Exact Meta matches require the same client, appointment, contact and owned hierarchy at the requested level. Conflicting duplicate stored IDs cannot receive credit at that level. Exact means Platform\'s stored winning match. A winner can still have a conflicting signal from another channel. The current projection cannot check that conflict, first touch or full evidence, and never infers DM credit. Booking ROAS divides expected bookingValue by covered positive USD spend.'} : {}),
      ...(access.report && access.uploads ? {agent1:'Agent 1 tasks, variations, files and upload status.'} : {}),
      ...(access.report ? {square:'Assignment alone cannot verify collections. Check dated coverage and keep currencies separate.'} : {}),
    },
    ...query,
  };
}
