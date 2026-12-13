import { z } from 'zod/v4';
import { VIEWS } from './catalog';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { squarePayments } from './square';
import type { TOOL_SPECS } from './schemas';

const grants = z.object({ report:z.boolean(), query:z.boolean(), uploads:z.boolean() });
type Scope = {
  timezone: string; metaComplete: boolean; ghlComplete: boolean; attributionAvailable: boolean; oldestMetaSync: Date | null;
};

const reports = {
  ad_breakdown: 'Meta campaign, ad_set or ad. Spend, reported leads, exact bookings, expected bookingValue USD, unpriced, unmatched, bookingRoas. All statuses by default.',
  creative_performance: 'Meta ad-level creative metrics and expected booking ROAS.',
  square_payments: 'Completed production Square payments, refunds and net collections by currency. Client only, location-local dates.',
  booking_breakdown: 'GHL created UTC excluding cancellations. Group by day, source, status or service. Requires complete GHL.',
  client_summary: 'Daily operations, goals and previous period. GHL created UTC excluding cancellations.',
  record_list: 'UTC daily counts for contacts (complete GHL) or form submissions (complete Meta). Named ad entities require complete Meta.',
  creative_uploads: 'Agent 1 task and upload snapshot. Omit dates.',
  speed_to_lead: 'GHL first human response and automated replies.',
  appointment_outcomes: 'GHL statuses by scheduled start, including cancellations.',
  stuck_opportunities: 'Open GHL deals by stale_days at data_as_of. Deal amounts do not prove collection.',
  lead_quality: 'Lead-form area answers and city coverage.',
  lead_sources: 'GHL contacts and non-cancelled bookings by contact source.',
} satisfies Record<typeof TOOL_SPECS.report.schema.shape.name.options[number],string>;

export async function describeData(tx: Tx, args: {client_id?: string; view?: string}) {
  const access = grants.parse(await callFn(tx,'report_access',{client_id:args.client_id}));
  if (args.view && !access.query) throw new ToolError('ACCESS_DENIED','Query access required for view schemas.');
  const views = access.query ? VIEWS.filter(v => !args.view || v.name === args.view) : [];
  if (args.view && !views.length) throw new ToolError('INVALID','Unknown view.');
  let coverage: (Scope & {square?: Awaited<ReturnType<typeof squarePayments>>}) | undefined;
  if (args.client_id && (access.query || access.report)) {
    const [scope] = await tx<Scope[]>`select c.reporting_timezone as timezone,c.meta_complete as "metaComplete",
      c.ghl_complete as "ghlComplete",c.attribution_available as "attributionAvailable",
      (select min(last_synced_at) from koup_data.source_accounts a where a.client_id=c.client_id
        and lower(a.platform) in ('facebook','meta') having bool_and(last_synced_at is not null)) as "oldestMetaSync"
      from koup_data.clients c where c.client_id=${args.client_id}`;
    if (!scope) throw new ToolError('NOT_FOUND','Client unavailable.');
    coverage = {
      ...scope,
      ...(access.report && !args.view ? {square:await squarePayments(tx,args.client_id)} : {}),
    };
  }
  const permitted = access.report ? Object.entries(reports).filter(([name]) => {
    if (name === 'creative_uploads') return access.uploads;
    if (name === 'record_list') return access.query && (!coverage || coverage.metaComplete || coverage.ghlComplete);
    if (name === 'booking_breakdown') return !coverage || coverage.ghlComplete;
    return true;
  }) : [];
  return {
    sources: access.query || access.report ? {
      windsor:'Meta spend and reported_leads on ad-account days. Incomplete sources cover only enabled accounts.',
      ghl:'GHL appointments and structured prices. Won deals and expected prices are separate from payments.',
      koup:'Agency-local booking creation dates and exact Meta attribution. Missing coverage is unknown.',
      ...(access.uploads ? {agent1:'Agent 1 tasks, variations, files and upload status.'} : {}),
      ...(access.report ? {square:'Use square_payments to verify period coverage. No booking or campaign link.'} : {}),
    } : {},
    coverage, reports:Object.fromEntries(permitted),
    views: views.map(v => ({name:v.name, description:v.description, requires:v.requires,
      columns:v.columns.map(({name,type,description}) => ({name,type,description}))})),
  };
}
