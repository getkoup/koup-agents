import { afterAll, beforeAll, expect, test } from 'bun:test';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, reportFixture } from './report-fixture';

// CAC for an unfinished UTC window. Meta coverage needs the oldest spend sync at
// or after the end day + 36 hours, so a realistic sync (never after now) cannot
// certify a window ending today or later. Only a future last_synced_at can.
let f: Awaited<ReturnType<typeof reportFixture>>;
const DAY = 86_400_000;
const today = new Date().toISOString().slice(0,10);
const shift = (n:number) => new Date(Date.parse(today) + n*DAY).toISOString().slice(0,10);
beforeAll(async () => {
  f = await reportFixture();
  // One booking and 10 spend on each UTC day from yesterday to tomorrow.
  await f.setup(`
    insert into src.agency_campaign(id,source_account_id,name) values (md5('c')::uuid,md5('meta')::uuid,'c');
    insert into src.agency_ad_group(id,campaign_id) values (md5('s')::uuid,md5('c')::uuid);
    insert into src.agency_ad(id,ad_group_id) values (md5('a')::uuid,md5('s')::uuid);
    insert into src.agency_ad_performance_daily(source_account_id,campaign_id,ad_group_id,ad_id,date,spend,
      messaging_conversations,meta_lead_forms,currency)
      select md5('meta')::uuid,md5('c')::uuid,md5('s')::uuid,md5('a')::uuid,'${today}'::date+n,10,1,0,'USD'
      from generate_series(-1,1) n;
    insert into src.agency_ghl_appointment(id,contact_id,integration_mapping_id,status,provider_created_at,deleted)
      select md5('u'||n)::uuid,md5('contact')::uuid,md5('ghl')::uuid,'confirmed',
        (('${today}'::date+n)::timestamp at time zone 'UTC') + interval '1 hour',false from generate_series(-1,1) n`);
}, 20_000);
afterAll(async () => { await f?.db.close(); });

async function summary(from:string, to:string) {
  const input = TOOL_SPECS.report.schema.parse({name:'client_summary',client_id:client,from,to});
  return JSON.parse(serialize(await runTool(f.tx,'report',input)));
}
const sync = (sql:string) => f.setup(`update src.agency_source_account set last_synced_at=${sql} where id=md5('meta')::uuid`);

test('a realistic sync cannot certify Meta for a window ending today or later', async () => {
  await sync('now()');
  for (const [from,to] of [[today,today],[shift(1),shift(1)]]) {
    const s = await summary(from!,to!);
    expect(s).toMatchObject({sources:{metaComplete:false,metaSync:'behind'},cac:null,prev:{cac:null},
      bookingCoverage:{current:{status:'complete',finished:false}}});
  }
});

test('an impossible future sync still withholds CAC from each unfinished window only', async () => {
  await sync(`'${shift(30)}'::timestamptz`);
  // Current today (unfinished), previous yesterday (finished).
  expect(await summary(today,today)).toMatchObject({sources:{metaComplete:true},spend:10,cac:null,
    bookings:{actual:1,coverage:'complete'},prev:{spend:10,bookings:1,cac:10},
    bookingCoverage:{change:null,current:{finished:false,status:'complete'},previous:{finished:true,status:'complete'}}});
  // Current tomorrow and previous today: both unfinished.
  expect(await summary(shift(1),shift(1))).toMatchObject({sources:{metaComplete:true},spend:10,cac:null,
    prev:{spend:10,bookings:1,cac:null},
    bookingCoverage:{change:null,current:{finished:false},previous:{finished:false}}});
  // Both finished: unchanged.
  expect(await summary(shift(-1),shift(-1))).toMatchObject({cac:10,prev:{cac:null},
    bookingCoverage:{current:{finished:true,status:'complete'},previous:{status:'unknown'}}});
});
