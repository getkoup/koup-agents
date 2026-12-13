import type { TransactionSql as Tx } from 'postgres';
import type { BookingDimension, BookingOverview, BookingRecord, BookingStatus, GroupRow, RecordPage, TaskRecord, UploadDimension, UploadOverview } from '@koup-agents/contracts';

import { maskDigits } from './mask';

const free = (v: string | null) => v == null ? null : maskDigits(v);

// Mask the same columns on both HTTP and MCP paths. IDs, timestamps, enums,
// attribution references and structured measures must not go through a text regex.
function taskFields({bucket: _, ...r}: TaskRecord & {bucket: string}): TaskRecord {
  return {...r,title:free(r.title) ?? 'Untitled task',offer:free(r.offer),variation:free(r.variation),category:free(r.category),
    assets:r.assets?.map(a=>({...a,name:free(a.name)})) ?? null};
}
function bookingFields(r: BookingRecord): BookingRecord {
  const c=r.contact;
  return {...r,source:free(r.source),service:free(r.service),category:free(r.category),calendar:free(r.calendar),
    createdBy:free(r.createdBy),contact:c && {...c,source:free(c.source),city:free(c.city),state:free(c.state),
      country:free(c.country),tags:c.tags?.map(tag=>maskDigits(tag ?? '')) ?? null}};
}
function groupFields(groups: GroupRow[] | null, dimension: string): GroupRow[] {
  return (groups ?? []).map(g=>dimension==='day' ? g : {...g,key:maskDigits(g.key)});
}
// Use the same sanitized key for aggregation and filtering, so masked groups
// can be opened without sending the underlying label to the browser.
const groupDigits = String.raw`\d(?:[\s\u00a0\u2007\u202f().-]?\d){6,}`;

interface Scope { clientId: string; offset: number; limit: number }
interface UploadArgs extends Scope { agent: string | null; dimension: UploadDimension }
interface BookingArgs extends Scope { from: string; to: string; dimension: BookingDimension }
type Summary = { total: number; amount: number; missing: number; groups: GroupRow[] | null; groupCount: number };
function pagination(s: Scope, total: number) {
  const next = s.offset + s.limit;
  return { offset: s.offset, nextOffset: next < total ? next : null };
}
function page<T>(s: Scope, rows: T[]): RecordPage<T> {
  return { rows: rows.slice(0,s.limit), offset: s.offset, nextOffset: rows.length > s.limit ? s.offset + s.limit : null };
}
// An empty key identifies a missing value, separate from a literal “Unlabeled” label.
function uploadBase(tx: Tx, a: UploadArgs, task?: string, fileOffset?: number) {
  return tx`select t.*, coalesce(regexp_replace(btrim(case ${a.dimension}::text when 'variation' then variation
      when 'offer' then offer else upload end),${groupDigits},'[number]','g'),'') as bucket
    from app_private.upload_rows(${a.clientId},${a.agent},${task ?? null},${fileOffset ?? 0}) t`;
}
export async function uploadOverview(tx: Tx, a: UploadArgs): Promise<UploadOverview | null> {
  const [scope] = await tx`select name from koup_data.clients where client_id=${a.clientId}`;
  if (!scope) return null;
  const [r] = await tx<(Summary & Pick<UploadOverview,'pending'|'pendingFiles'|'attention'|'uploaded'|'untracked'|'production'>)[]>`
    with jobs as materialized (${uploadBase(tx,a)}), grouped as (
      select bucket as key,count(*)::int as count,sum(files)::int as amount,0 as missing from jobs group by bucket
    ), shown as (select * from grouped order by
      case when ${a.dimension}::text='stage' then array_position(array['in_queue','need_attention','uploaded','production','untracked'],key) end,
      count desc,key limit ${a.limit} offset ${a.offset})
    select count(*)::int as total,coalesce(sum(files),0)::int as amount,0 as missing,
      count(*) filter(where upload='in_queue')::int as pending,
      coalesce(sum(files) filter(where upload='in_queue'),0)::int as "pendingFiles",
      count(*) filter(where upload='need_attention')::int as attention,
      count(*) filter(where upload='uploaded')::int as uploaded,
      count(*) filter(where upload='production')::int as production,
      count(*) filter(where upload='untracked')::int as untracked,
      (select count(*)::int from grouped) as "groupCount",(select jsonb_agg(shown) from shown) as groups from jobs`;
  if (!r) return null;
  return { client:maskDigits(scope.name),name:'creative_uploads',dimension:a.dimension,...r,groups:groupFields(r.groups,a.dimension),...pagination(a,r.groupCount) };
}

export async function uploadRecords(tx: Tx, a: UploadArgs & { key?: string; task?: string; fileOffset?: number }) {
  const rows = await tx<(TaskRecord & {bucket:string})[]>`select * from (${uploadBase(tx,a,a.task,a.fileOffset)}) j
    where (${a.key ?? null}::text is null or bucket=${a.key ?? null})
    order by (upload='in_queue') desc,due nulls last,created desc,id limit ${a.limit+1} offset ${a.offset}`;
  return page(a,rows.map(taskFields));
}

// One appointment is counted once. The daily booking definition uses creation time in UTC.
// Creative-specific details use the same status, ownership and timezone rules as creativeReport.
type AdScope = { level?: 'ad'|'ad_set'|'campaign'; adId: string; statuses: readonly BookingStatus[] };
function bookingBase(tx: Tx, a: BookingArgs, ad?: AdScope) {
  const zone = ad ? tx`(select reporting_timezone from koup_data.clients where client_id=${a.clientId})` : tx`'UTC'`;
  // An exact campaign match need not resolve an individual ad. Use the same
  // ownership test as ad_breakdown for the specific hierarchy level requested.
  const ownership = !ad ? null : ad.level==='campaign'
    ? tx`x.campaign_id=${ad.adId} and exists(select from koup_data.campaigns c
        join koup_data.meta_spend_accounts s on s.client_id=c.client_id and s.id=c.source_account_id
        where c.client_id=x.client_id and c.id=x.campaign_id)`
    : ad.level==='ad_set'
    ? tx`x.ad_set_id=${ad.adId} and exists(select from koup_data.ad_sets g
        join koup_data.campaigns c on c.client_id=g.client_id and c.id=g.campaign_id
        join koup_data.meta_spend_accounts s on s.client_id=c.client_id and s.id=c.source_account_id
        where g.client_id=x.client_id and g.id=x.ad_set_id and g.campaign_id=x.campaign_id)`
    : tx`x.ad_id=${ad.adId} and exists(select from koup_data.ads d
        join koup_data.campaigns c on c.client_id=d.client_id and c.id=d.campaign_id
        join koup_data.meta_spend_accounts s on s.client_id=c.client_id and s.id=c.source_account_id
        where d.client_id=x.client_id and d.id=x.ad_id and d.campaign_id=x.campaign_id and d.ad_set_id=x.ad_set_id)`;
  const eligible = ad ? tx`not b.deleted and b.status=any(${[...ad.statuses]}::text[])
    and exists(select from koup_data.meta_booking_matches x where x.client_id=b.client_id and x.appointment_id=b.id
        and x.contact_id=b.contact_id and ${ownership})`
    : tx`not coalesce(b.deleted,false) and b.status <> 'cancelled'`;
  return tx`select b.*, coalesce(lower(btrim(b.analytics_lead_source)),'') as label,
    coalesce(case ${a.dimension}::text when 'service' then regexp_replace(app_private.mask_text(btrim(b.analytics_service),null),${groupDigits},'[number]','g') when 'status' then b.status
      when 'day' then to_char(b.created_at at time zone 'UTC','YYYY-MM-DD') else regexp_replace(app_private.mask_text(lower(btrim(b.analytics_lead_source)),null),${groupDigits},'[number]','g') end,'') as bucket
    from koup_data.appointments b where b.client_id=${a.clientId} and ${eligible}
      and b.created_at >= (${a.from}::date::timestamp at time zone ${zone})
      and b.created_at < ((${a.to}::date+1)::timestamp at time zone ${zone})`;
}

// One normalized label test (lower, trimmed) for DM totals and DM fields on day groups.
const dmLabel = (tx: Tx) => tx`label in ('dm','dm lead','direct message')`;
// count, structured USD value and unpriced count of DM-labelled bookings, in one aggregate pass.
const dmMeasures = (tx: Tx) => tx`count(*) filter(where ${dmLabel(tx)})::int as dm,
      (coalesce(sum(booking_value_cents) filter(where ${dmLabel(tx)}),0)/100.0)::float8 as "dmValue",
      count(*) filter(where ${dmLabel(tx)} and booking_value_cents is null)::int as "dmMissing"`;

export async function bookingOverview(tx: Tx, a: BookingArgs): Promise<BookingOverview | null> {
  const [scope] = await tx`select name from koup_data.clients where client_id=${a.clientId} and ghl_complete`;
  if (!scope) return null;
  const [r] = await tx<(Summary & Pick<BookingOverview,'dm'|'dmValue'|'dmMissing'|'unlabeled'>)[]>`
    with appts as materialized (${bookingBase(tx,a)}), grouped as (
      select bucket as key,count(*)::int as count,coalesce(sum(booking_value_cents),0)/100.0 as amount,
        count(*) filter(where booking_value_cents is null)::int as missing
        ${a.dimension==='day' ? tx`,${dmMeasures(tx)}` : tx``} from appts group by bucket
    ), shown as (select * from grouped order by case when ${a.dimension}::text='day' then key end,count desc,key
      limit ${a.limit} offset ${a.offset})
    select count(*)::int as total,(coalesce(sum(booking_value_cents),0)/100.0)::float8 as amount,
      count(*) filter(where booking_value_cents is null)::int as missing,
      ${dmMeasures(tx)},
      count(*) filter(where label='')::int as unlabeled,
      (select count(*)::int from grouped) as "groupCount",(select jsonb_agg(shown) from shown) as groups from appts`;
  if (!r) return null;
  return { client:maskDigits(scope.name),from:a.from,to:a.to,name:'booking_breakdown',dimension:a.dimension,...r,groups:groupFields(r.groups,a.dimension),...pagination(a,r.groupCount) };
}

export async function bookingRecords(tx: Tx, a: BookingArgs & { key?: string; bookingId?: string; contactSource?: string; ad?: AdScope }) {
  const rows = await tx<BookingRecord[]>`
    with chosen as materialized (
      select * from (${bookingBase(tx,a,a.ad)}) b
      where (${a.key ?? null}::text is null or b.bucket=${a.key ?? null})
        ${a.contactSource!==undefined ? tx`and coalesce((select nullif(c.source,'') from koup_data.contacts c
          where c.client_id=${a.clientId} and c.id=b.contact_id),'unknown')=${a.contactSource}` : tx``}
        and (${a.bookingId??null}::uuid is null or b.id=${a.bookingId??null})
      order by b.created_at desc,b.id limit ${a.limit+1} offset ${a.offset}
    )
    select b.id,b.created_at as created,b.starts_at as starts,b.status,
      app_private.mask_text(b.calendar_name,null) as calendar,app_private.mask_text(b.created_by_source,null) as "createdBy",
      app_private.mask_text(b.analytics_category,null) as category,app_private.mask_text(b.analytics_service,null) as service,
      app_private.mask_text(b.analytics_lead_source,null) as source,
      (b.booking_value_cents/100.0)::float8 as value,
      case when c.id is not null then jsonb_build_object('key',left(c.contact_key,12),
        'source',app_private.mask_text(c.source,null),'tags',array(select app_private.mask_text(tag,null) from unnest(c.tags) tag limit 100),
        'city',app_private.mask_text(c.city,null),'state',app_private.mask_text(c.state,null),'country',app_private.mask_text(c.country,null),
        'created',c.created_at,'campaign',c.first_touch_meta_campaign_id,'ad',c.first_touch_meta_ad_id) end as contact
    from chosen b left join koup_data.contacts c on c.client_id=b.client_id and c.id=b.contact_id and c.client_id=${a.clientId}
      and c.id=any(array(select contact_id from chosen where contact_id is not null))
    order by b.created_at desc,b.id`;
  return page(a,rows.map(bookingFields));
}
