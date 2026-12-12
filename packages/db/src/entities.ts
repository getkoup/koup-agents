import type { TransactionSql as Tx } from 'postgres';
import { reportPeriod, type EntityKind, type EntityRecord, type RecordPage } from '@koup-agents/contracts';
import { maskDigits } from './mask';

type AdKind = 'campaign' | 'ad_set' | 'ad';
interface Args {
  clientId: string; from: string; to: string; offset: number; limit: number; entity: EntityKind;
  recordId?: string; matchName?: string; parentKind?: AdKind; parentId?: string; source?: string; day?: string;
}
const args = new Set(['clientId', 'from', 'to', 'offset', 'limit', 'entity', 'recordId', 'matchName',
  'parentKind', 'parentId', 'source', 'day']);
const adLabels = { campaign: 'Campaign', ad_set: 'Ad set', ad: 'Ad' };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const free = (value: string | null) => value == null ? null : maskDigits(value);
const subtitle = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ');
function section(title: string, fields: Record<string, string | null>) {
  return { title, fields: Object.entries(fields).map(([label, value]) => ({ label, value })) };
}

function validate(a: Args) {
  if (Object.keys(a).some(key => !args.has(key))) throw new Error('Unsupported record filter.');
  const person = a.entity === 'lead' || a.entity === 'contact';
  if (!person && !Object.hasOwn(adLabels, a.entity)) throw new Error('Invalid entity kind.');
  if (!uuid.test(a.clientId) || (a.recordId !== undefined && !uuid.test(a.recordId))) throw new Error('Invalid record scope.');
  if (!Number.isSafeInteger(a.offset) || a.offset < 0 || !Number.isSafeInteger(a.limit) || a.limit < 1 || a.limit > 100)
    throw new Error('Invalid record page.');
  if (!a.from || !a.to || typeof reportPeriod(a.from, a.to) === 'string') throw new Error('Invalid report period.');
  if (a.day !== undefined && (!person || typeof reportPeriod(a.day, a.day) === 'string' || a.day < a.from || a.day > a.to))
    throw new Error('Choose a lead or contact day in the report period.');
  if (a.matchName !== undefined && (person || a.recordId !== undefined || !a.matchName.trim()))
    throw new Error('Choose one ad entity name, external ID or record ID.');
  if (a.source !== undefined && (a.entity !== 'contact' || typeof a.source !== 'string'))
    throw new Error('Source applies only to contacts.');
  if (a.parentId !== undefined || a.parentKind !== undefined) {
    if (a.entity !== 'lead' || !a.parentKind || !Object.hasOwn(adLabels, a.parentKind) || !a.parentId || !uuid.test(a.parentId))
      throw new Error('Lead filters require an ad, ad set or campaign and its record ID.');
  }
}

// Caller establishes the acting user and authorizes the source. All filters narrow that scope.
export async function entityRecords(tx: Tx, a: Args): Promise<RecordPage<EntityRecord>> {
  validate(a);
  const rows = a.entity === 'lead' ? await leads(tx, a)
    : a.entity === 'contact' ? await contacts(tx, a) : await advertising(tx, a, a.entity);
  return { rows: rows.slice(0, a.limit), offset: a.offset, nextOffset: rows.length > a.limit ? a.offset + a.limit : null };
}

type Lead = {
  id: string; occurred_at: Date; lead_form_id: string | null; area_answer: string | null; city: string | null;
  source_account_id: string; campaign_id: string | null; ad_set_id: string | null; ad_id: string | null;
  campaign: string | null; ad_set: string | null; ad: string | null;
};
async function leads(tx: Tx, a: Args): Promise<EntityRecord[]> {
  const parent = a.parentKind === 'ad' ? tx`l.ad_id` : a.parentKind === 'ad_set' ? tx`l.ad_set_id` : tx`l.campaign_id`;
  const rows = await tx<Lead[]>`
    with chosen as materialized (
      select l.id,l.client_id,l.occurred_at,l.lead_form_id,l.area_answer,l.city,l.source_account_id,l.campaign_id,l.ad_set_id,l.ad_id
      from koup_data.leads l where l.client_id=${a.clientId}
        and l.occurred_at >= (${a.day ?? a.from}::date::timestamp at time zone 'UTC')
        and l.occurred_at < ((${a.day ?? a.to}::date+1)::timestamp at time zone 'UTC')
        ${a.recordId ? tx`and l.id=${a.recordId}` : tx``}
        ${a.parentId ? tx`and ${parent}=${a.parentId}` : tx``}
      order by l.occurred_at desc,l.id limit ${a.limit + 1} offset ${a.offset}
    )
    select l.*,app_private.mask_text(c.name,null) as campaign,app_private.mask_text(s.name,null) as ad_set,
      app_private.mask_text(d.name,null) as ad
    from chosen l
    left join koup_data.campaigns c on c.client_id=${a.clientId} and c.client_id=l.client_id
      and c.id=l.campaign_id and c.source_account_id=l.source_account_id
    left join koup_data.ad_sets s on s.client_id=${a.clientId} and s.client_id=l.client_id and s.id=l.ad_set_id
    left join koup_data.ads d on d.client_id=${a.clientId} and d.client_id=l.client_id and d.id=l.ad_id
    order by l.occurred_at desc,l.id`;
  return rows.map(r => {
    const occurred = r.occurred_at.toISOString();
    return {
      id: r.id, kind: 'lead', title: 'Form lead · ' + r.id.slice(0, 8),
      subtitle: subtitle(occurred, free(r.city), free(r.campaign)),
      sections: [
        section('Form submission', { 'Lead ID': r.id, 'Received (UTC)': occurred, 'Form ID': r.lead_form_id,
          City: free(r.city), 'Lives in service area': r.area_answer }),
        section('Ad attribution', { Campaign: free(r.campaign), 'Campaign ID': r.campaign_id, 'Ad set': free(r.ad_set),
          'Ad set ID': r.ad_set_id, Ad: free(r.ad), 'Ad ID': r.ad_id, 'Source account ID': r.source_account_id }),
      ],
    };
  });
}

type Contact = {
  id: string; created_at: Date; source: string | null; city: string | null; state: string | null; country: string | null;
  tags: string[]; first_touch_meta_campaign_id: string | null; first_touch_meta_ad_id: string | null;
  booked: Date | null; service: string | null; category: string | null; status: string | null; booking_source: string | null;
};
async function contacts(tx: Tx, a: Args): Promise<EntityRecord[]> {
  // Match the lead_sources report's exact buckets. Only contact creation is narrowed by day.
  const rows = await tx<Contact[]>`
    with chosen as materialized (
      select c.id,c.client_id,c.created_at,c.source,c.tags,c.city,c.state,c.country,
        c.first_touch_meta_campaign_id,c.first_touch_meta_ad_id
      from koup_data.contacts c where c.client_id=${a.clientId}
        and c.created_at >= (${a.day ?? a.from}::date::timestamp at time zone 'UTC')
        and c.created_at < ((${a.day ?? a.to}::date+1)::timestamp at time zone 'UTC')
        ${a.recordId ? tx`and c.id=${a.recordId}` : tx``}
        ${a.source === undefined ? tx`` : tx`and coalesce(nullif(c.source,''),'unknown')=${a.source}`}
      order by c.created_at desc,c.id limit ${a.limit + 1} offset ${a.offset}
    ), latest as (
      select distinct on (b.client_id,b.contact_id) b.client_id,b.contact_id,b.created_at,b.analytics_service,
        b.analytics_category,b.status,b.analytics_lead_source
      from koup_data.appointments b where b.client_id=${a.clientId}
        and b.contact_id=any(array(select id from chosen)) and not coalesce(b.deleted,false) and b.status <> 'cancelled'
        and b.created_at >= (${a.from}::date::timestamp at time zone 'UTC')
        and b.created_at < ((${a.to}::date+1)::timestamp at time zone 'UTC')
      order by b.client_id,b.contact_id,b.created_at desc,b.id
    )
    select c.id,c.created_at,c.first_touch_meta_campaign_id,c.first_touch_meta_ad_id,
      app_private.mask_text(c.source,null) as source,app_private.mask_text(c.city,null) as city,
      app_private.mask_text(c.state,null) as state,app_private.mask_text(c.country,null) as country,
      array(select app_private.mask_text(tag,null) from unnest(c.tags) tag where tag is not null limit 100) as tags,
      b.created_at as booked,b.status,app_private.mask_text(b.analytics_service,null) as service,
      app_private.mask_text(b.analytics_category,null) as category,app_private.mask_text(b.analytics_lead_source,null) as booking_source
    from chosen c left join latest b on b.client_id=c.client_id and b.contact_id=c.id
    order by c.created_at desc,c.id`;
  return rows.map(r => {
    const created = r.created_at.toISOString();
    return {
      id: r.id, kind: 'contact', title: 'GHL contact · ' + r.id.slice(0, 8),
      subtitle: subtitle(created, free(r.source) || 'Unknown source', free(r.city)),
      sections: [
        section('Contact', { 'Contact ID': r.id, 'Created (UTC)': created, Source: free(r.source),
          Tags: r.tags.map(maskDigits).join(', ') || null, City: free(r.city), State: free(r.state), Country: free(r.country) }),
        section('First touch', { 'Meta campaign ID': r.first_touch_meta_campaign_id, 'Meta ad ID': r.first_touch_meta_ad_id }),
        ...(r.booked ? [section('Latest booking created in period', { 'Booked (UTC)': r.booked.toISOString(),
          Service: free(r.service), Category: free(r.category), Status: r.status, 'Lead source': free(r.booking_source) })] : []),
      ],
    };
  });
}

type AdRow = {
  id: string; name: string | null; external_id: string | null; status: string | null; daily_budget: string | null;
  campaign_id: string; campaign: string | null; ad_set_id: string | null; ad_set: string | null;
  source_account_id: string; objective: string | null; campaign_type: string | null;
  currency: string | null; spend: string | null; clicks: string | null; impressions: string | null;
  reported_leads: string | null; cpl: string | null; last_spend: string | null;
};

async function advertising(tx: Tx, a: Args, kind: AdKind): Promise<EntityRecord[]> {
  const view = kind === 'ad' ? tx`koup_data.ads` : kind === 'ad_set' ? tx`koup_data.ad_sets` : tx`koup_data.campaigns`;
  const metricId = kind === 'ad' ? tx`p.ad_id` : kind === 'ad_set' ? tx`p.ad_set_id` : tx`p.campaign_id`;
  const match = a.matchName?.trim();
  // Resolve names across the whole client before paging. A collision with an external ID is ambiguous too.
  const rows = await tx<AdRow[]>`
    with candidates as (
      select e.id,e.client_id,e.name,e.external_id,e.status,
        ${kind === 'campaign' ? tx`e.id` : tx`e.campaign_id`} as campaign_id,
        ${kind === 'ad' ? tx`e.ad_set_id` : tx`null::uuid`} as ad_set_id,
        ${kind === 'ad' ? tx`null::numeric` : tx`e.daily_budget`} as daily_budget,
        ${match ? tx`count(*) over ()` : tx`1`} as matches
      from ${view} e where e.client_id=${a.clientId}
        ${a.recordId ? tx`and e.id=${a.recordId}` : tx``}
        ${match ? tx`and (lower(btrim(e.name))=lower(${match}) or lower(btrim(e.external_id))=lower(${match}))` : tx``}
    ), chosen as materialized (
      select * from candidates where matches=1 order by name,id limit ${a.limit + 1} offset ${a.offset}
    ), metrics as (
      select p.client_id,${metricId} as id,
        case when count(distinct p.currency)<=1 then sum(p.spend) end as spend,
        case when count(distinct p.currency)=1 then min(p.currency) end as currency,
        sum(p.impressions) as impressions,sum(p.clicks) as clicks,sum(p.reported_leads) as reported_leads,
        to_char(max(p.date) filter(where p.spend>0),'YYYY-MM-DD') as last_spend
      from koup_data.ad_daily p where p.client_id=${a.clientId} and p.date between ${a.from}::date and ${a.to}::date
        and ${metricId}=any(array(select id from chosen))
      group by p.client_id,${metricId}
    )
    select e.id,e.external_id,app_private.mask_text(e.status,null) as status,e.daily_budget,app_private.mask_text(e.name,null) as name,
      e.campaign_id,app_private.mask_text(c.name,null) as campaign,c.source_account_id,
      app_private.mask_text(c.objective,null) as objective,app_private.mask_text(c.campaign_type,null) as campaign_type,
      e.ad_set_id,${kind === 'ad' ? tx`app_private.mask_text(s.name,null)` : tx`null::text`} as ad_set,
      m.spend,m.currency,m.impressions,m.clicks,m.reported_leads,m.last_spend,
      round(m.spend/nullif(m.reported_leads,0),2) as cpl
    from chosen e
    join koup_data.campaigns c on c.client_id=${a.clientId} and c.client_id=e.client_id and c.id=e.campaign_id
    ${kind === 'ad' ? tx`left join koup_data.ad_sets s on s.client_id=${a.clientId} and s.client_id=e.client_id
      and s.id=e.ad_set_id and s.campaign_id=e.campaign_id` : tx``}
    left join metrics m on m.client_id=e.client_id and m.id=e.id
    order by e.name,e.id`;
  const label = adLabels[kind];
  return rows.map(r => ({
    id: r.id, kind, externalId: r.external_id, title: free(r.name) || label + ' · ' + r.id.slice(0, 8),
    subtitle: subtitle(label, free(r.status), kind === 'campaign' ? free(r.objective) : free(r.campaign)),
    sections: [
      section(label, { [label + ' ID']: r.id, 'External ID': r.external_id, Status: free(r.status),
        ...(kind === 'ad' ? {} : { 'Daily budget': r.daily_budget }) }),
      section('Campaign details', {
        ...(kind === 'campaign' ? {} : { Campaign: free(r.campaign), 'Campaign ID': r.campaign_id }),
        ...(kind === 'ad' ? { 'Ad set': free(r.ad_set), 'Ad set ID': r.ad_set_id } : {}),
        Objective: free(r.objective), Type: free(r.campaign_type), 'Source account ID': r.source_account_id,
      }),
      section(`Performance · ${a.from} – ${a.to}`, {
        Currency: r.currency, Spend: r.spend, Impressions: r.impressions, Clicks: r.clicks,
        'Reported leads': r.reported_leads, 'Cost per reported lead': r.cpl, 'Last spend date': r.last_spend,
      }),
    ],
  }));
}
