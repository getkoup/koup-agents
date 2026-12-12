import { expect, test } from 'bun:test';
import { z } from 'zod/v4';
import { uploadRecords, bookingRecords, bookingOverview } from '@koup-agents/db';
import { reportPeriod } from '@koup-agents/contracts';
import { buildQuery, queryData } from '../src/query';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import type { Tx } from '../src/db';
import { VIEWS } from '../src/catalog';

test('tool discovery retains every data view and exposes report filters', async () => {
  const response = await runTool({unsafe: async () => [{r:true}]} as unknown as Tx, 'describe_data', {});
  const description = JSON.parse(serialize(response));
  expect(description.views).toHaveLength(VIEWS.length);
  expect(description.sources.windsor).toContain('reported_leads');
  expect(description.sources.ghl).toContain('appointments');
  expect(JSON.stringify(z.toJSONSchema(TOOL_SPECS.report.schema, {io:'input'}))).toContain('creative_performance');
});

test('periods use inclusive UTC calendar days and reject rollover dates', () => {
  expect(reportPeriod('2026-01-01','2026-04-02')).toEqual({from:'2026-01-01',to:'2026-04-02'});
  expect(reportPeriod('2026-01-01','2026-04-03')).toBe('limit');
  expect(reportPeriod('2026-02-29','2026-03-01')).toBe('invalid');
  expect(reportPeriod(undefined,'2026-13-02')).toBe('invalid');
  expect(reportPeriod('2026-01-09','2026-01-08')).toBe('reversed');
});

test('query paging requires order and advances only over delivered rows', async () => {
  const page = {view:'ads',columns:['name','id'],offset:15,limit:100};
  expect(() => buildQuery(page)).toThrow(/order_by/);
  const ordered = {...page, order_by:[{column:'id',dir:'asc' as const}]};
  expect(buildQuery(ordered).sql).toContain('offset 15');
  const tx = {unsafe: async () => Array.from({length:100},(_,id) => ({name:'x'.repeat(500),id}))} as unknown as Tx;
  const data = JSON.parse(serialize(await queryData(tx, ordered)));
  expect(data.rows.length).toBeLessThan(100);
  expect(data.row_count).toBe(data.rows.length);
  expect(data.nextOffset).toBe(15 + data.rows.length);
});

test('creative tools retain nulls for incomplete sources and compute ratios over cents', async () => {
  const client_id = '00000000-0000-4000-8000-000000000012';
  const args = {client_id,name:'creative_performance',statuses:['confirmed'],offset:0};
  expect(TOOL_SPECS.report.schema.safeParse(args).success).toBe(true);
  expect(TOOL_SPECS.report.schema.safeParse({...args,statuses:['won']}).success).toBe(false);
  const report = async (available:boolean) => {
    let part = 0;
    const sums = {spend:'300',value:'100',leads:4,bookings:2,unpriced:1};
    const tx = Object.assign(async () => ++part===1 ? [{reporting_timezone:'UTC',attribution_available:available}] :
      [{...sums, n:2, currencies:['USD'], ads:[{...sums,id:'x',name:'Ad'}]}],
      {unsafe:async () => [{r:{data_as_of:'2026-12-11'}}]}) as unknown as Tx;
    return JSON.parse(serialize(await runTool(tx, 'report', args)));
  };
  const complete = await report(true);
  expect(complete.nextOffset).toBe(1);
  expect(complete.totals).toMatchObject({bookingRoas:0.333333,bookingValue:1,unpriced:1});
  const partial = await report(false);
  expect(partial.totals).toMatchObject({bookingRoas:null,bookingValue:null,bookings:null,leads:4});
});

test('a campaign match without an ad still qualifies for the campaign breakdown', async () => {
  const id = '00000000-0000-4000-8000-000000000012';
  let query = '';
  const tx = Object.assign(async () => [{reporting_timezone:'UTC', attribution_available:true}],
    {unsafe:async (sql:string) => {
      if (sql.includes('app_mcp')) return [{r:{data_as_of:'2026-12-11'}}];
      query=sql;
      return [];
    }}) as unknown as Tx;
  await runTool(tx,'report',{name:'ad_breakdown',level:'campaign',client_id:id});
  expect(query).toContain('join owned a on a.id=x.campaign_id group by');
  expect(query).not.toContain('ad_id is not null');
  expect(query).toContain('or b.id is not null');
  await runTool(tx,'report',{name:'ad_breakdown',level:'ad_set',client_id:id});
  expect(query).toContain('a.id=x.ad_set_id and a.campaign_id=x.campaign_id group by');
});

test('the structured report catalog accepts only declared component inputs',async()=>{
  const client_id='00000000-0000-4000-8000-000000000012';
  const spec=TOOL_SPECS.report.schema;
  const upload={client_id,name:'creative_uploads',task_stage:'in_queue',dimension:'variation'};
  expect(spec.safeParse(upload).success).toBe(true);
  expect(spec.safeParse({...upload,sql:'select'}).success).toBe(false);
  expect(spec.safeParse({...upload,task_stage:'success'}).success).toBe(false);
  expect(spec.safeParse({client_id,name:'booking_breakdown',dimension:'source',update_of:12}).success).toBe(true);
  const tx={unsafe:async()=>[{r:{data_as_of:'2026-12-11'}}]} as unknown as Tx;
  await expect(runTool(tx,'report',{...upload,from:'2026-12-05'})).rejects.toThrow(/current snapshot/);
  await expect(runTool(tx,'report',{...upload,dimension:'day'})).rejects.toThrow(/current snapshot/);
});

test('task previews and drill-downs mask seven digits in labels and filenames without changing dates or IDs',async()=>{
  const client_id='00000000-0000-4000-8000-000000000012';
  const due='2026-12-12T12:00:00Z';
  const tx=Object.assign(async (sql:TemplateStringsArray)=>{
    if (sql[0].includes('select name')) return [{name:'Client'}];
    if (sql[0].includes('with jobs')) return [{groups:[{key:'Offer 5551234'}]}];
    return [{id:client_id,title:'Call 5551234',offer:'Offer 5551234',variation:'5551234',
      bucket:'Offer 5551234',assets:[{name:'image_5551234.png'}],due}];
  },{unsafe:async()=>[{r:{}}]}) as unknown as Tx;
  const tool=serialize(await runTool(tx,'report',{client_id,name:'creative_uploads',dimension:'offer'}));
  expect(tool).not.toContain('5551234');
  expect(tool).toContain('Call [number]');
  expect(tool).toContain('Offer [number]');
  const result=await uploadRecords(tx,{clientId:client_id,agent:null,dimension:'offer',offset:0,limit:10});
  expect(JSON.stringify(result)).not.toContain('5551234');
  expect(result.rows[0]).toMatchObject({id:client_id,due,assets:[{name:'image_[number].png'}]});
  expect(result.rows[0]).not.toHaveProperty('bucket');
});
test('booking free text and contact tags are masked while structured identifiers and day groups survive',async()=>{
  const date='2026-12-12';
  const tx=(async (sql:TemplateStringsArray)=>{
    if (sql[0].includes('select name')) return [{name:'Client'}];
    if (sql[0].includes('with appts')) return [{groups:[{key:date}]}];
    return [{service:'Call 5551234',calendar:'5551234',created:date,
      contact:{tags:['5551234','t@example.com','555\u202f1234'],ad:'123456789',city:'5551234',key:'123456789abc'}}];
  }) as unknown as Tx;
  const a={clientId:'test',from:date,to:date,dimension:'day' as const,offset:0,limit:10};
  const result=await bookingRecords(tx,a);
  expect(JSON.stringify(result)).not.toContain('5551234');
  expect(result.rows[0]).toMatchObject({created:date,contact:{
    ad:'123456789',key:'123456789abc',tags:['[number]','[email]','[phone]']}});
  expect((await bookingOverview(tx,a))?.groups[0].key).toBe(date);
});
