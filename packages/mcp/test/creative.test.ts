import { expect, test } from 'bun:test';
import { z } from 'zod/v4';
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
