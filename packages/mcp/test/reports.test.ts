import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

let f: Awaited<ReturnType<typeof reportFixture>>;
beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name)
      select md5(c)::uuid,md5(case when c='foreign' then 'other' else 'meta' end)::uuid,c
      from unnest(array['DM sale','Form','foreign']) c;
    insert into src.agency_ad_group(id,campaign_id) values (md5('set')::uuid,md5('DM sale')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('ad')::uuid,md5('set')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,
      messaging_conversations,meta_lead_forms,currency)
      select md5(account)::uuid,md5('DM sale')::uuid,md5('set')::uuid,md5('ad')::uuid,day::date,amount,4,20,'USD'
      from (values ('meta','2025-03-08',20),('meta','2025-03-09',80),('other','2025-03-09',99)) v(account,day,amount);
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted,
      analytics_parse_status,analytics_price_cents)
      select md5(i::text)::uuid,md5('contact')::uuid,md5('ghl')::uuid,
        (case when i=2 then 'cancelled' else 'confirmed' end)::src.agency_appointment_status,
        case i when 7 then '2025-03-08 04:59Z' when 8 then '2025-03-10 04:00Z'
          when 2 then '2025-03-10 03:59Z' else '2025-03-08 05:00Z' end::timestamptz,
        i=9, case when i=3 then 'review' else 'structured' end,12550
      from generate_series(1,10) i;
    insert into src.agency_analytics_attribution(client_id,appointment_id,contact_id,source,match_level,campaign_id,ad_group_id,ad_id)
      select '${client}',md5(i::text)::uuid,md5('contact')::uuid,'meta',case when i=5 then 'tag' else 'exact' end,
        md5(c)::uuid,case when i<=2 then md5('set')::uuid end,case when i=1 then md5('ad')::uuid end
      from (values (1,'DM sale'),(1,'DM sale'),(2,'DM sale'),(3,'DM sale'),(4,'Form'),(5,'Form'),(6,'foreign'),
        (7,'Form'),(8,'Form'),(9,'Form'),(10,'DM sale'),(10,'Form')) v(i,c)
  `);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

const period = { from:'2025-03-08', to:'2025-03-09' };
async function report(args: Record<string,unknown> = {}) {
  const input = TOOL_SPECS.report.schema.parse({ name:'ad_breakdown', client_id:client, ...period, ...args });
  return JSON.parse(serialize(await runTool(f.tx,'report',input)));
}

test('adding expected value to campaign rows keeps daily spend separate and reconciles selected bookings', async () => {
  const first = await report({level:'campaign',limit:1});
  expect(first).toMatchObject({ ...period, timezone:'America/New_York', totalRows:2, nextOffset:1, bookingCurrency:'USD',
    totals:{ spend:100, leads:8, bookings:4, unpriced:1, bookingValue:376.5, bookingRoas:3.765 },
    unmatched:{ bookings:3, unpriced:0, bookingValue:376.5 } });
  expect(first.rows).toMatchObject([{ name:'DM sale', spend:100, bookings:3, unpriced:1, bookingValue:251, bookingRoas:2.51 }]);
  const second = await report({level:'campaign',offset:first.nextOffset,limit:1});
  expect(second.rows).toMatchObject([{name:'Form',spend:0,bookings:1,bookingValue:125.5,bookingRoas:null}]);
  expect(second.nextOffset).toBeNull();
  expect(second.totals).toEqual(first.totals);
});

test('exact matches at each level, agency-local DST boundaries and selected statuses', async () => {
  expect((await report({level:'campaign',statuses:['confirmed']})).totals).toMatchObject({bookings:3,bookingValue:251,unpriced:1});
  expect((await report({level:'ad_set'})).totals).toMatchObject({bookings:2,bookingValue:251});
  expect((await report({level:'ad'})).totals).toMatchObject({bookings:1,bookingValue:125.5});
  expect((await report({name:'creative_performance'})).totals).toMatchObject({bookings:1,bookingValue:125.5});
  await expect(report({name:'creative_performance',level:'campaign'})).rejects.toThrow(/ad_breakdown/);
  await expect(report({client_id:other})).rejects.toThrow(/NOT_FOUND/);
});

test('partial attribution is unknown and cross-currency sums are refused', async () => {
  await f.setup("update app.source_connection set enabled=false where platform='ghl'");
  try {
    const partial = await report({level:'campaign'});
    expect(partial.sources.ghlComplete).toBe(false);
    expect(partial.unmatched).toBeNull();
    expect(partial.rows[0]).toMatchObject({spend:100,bookings:null,bookingValue:null,bookingRoas:null,unpriced:null,cac:null});
    expect(partial.warning).toBeTruthy();
    await f.setup("update src.agency_ad_performance_daily set currency='CAD' where date='2025-03-08'");
    await expect(report({level:'campaign'})).rejects.toThrow(/currencies/);
  } finally {
    await f.setup("update app.source_connection set enabled=true; update src.agency_ad_performance_daily set currency='USD'");
  }
});

test('Meta leads choose conversations, website leads or instant forms once per performance row', async () => {
  await f.setup(`
    insert into src.agency_ad_group(id,campaign_id,destination_type)
      select md5(kind)::uuid,md5('Form')::uuid,kind from unnest(array['WEBSITE','ON_AD','UNDEFINED']) kind;
    update src.agency_campaign set objective='OUTCOME_LEADS' where name='Form';
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,date,leads,meta_lead_forms,currency)
      select md5('meta')::uuid,md5('Form')::uuid,md5(kind)::uuid,'2025-03-09',7,forms,'USD'
      from (values ('WEBSITE',1),('ON_AD',2),('UNDEFINED',0),('UNDEFINED',3)) v(kind,forms)
  `);
  expect((await report({level:'campaign'})).totals.leads).toBe(8+7+2+7+3);
});
