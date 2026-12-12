import { expect, test } from 'bun:test';
import { completedReports, resolvedPeriod } from '../src/report-events';
import { creativeFilters } from '../src/creative';
import { buildPrompt } from '../src/prompt';
import { clarification } from '../src/clarification';
import type { Q } from '../src/db';

const client_id = '00000000-0000-4000-8000-000000000012';
const filters = (params: string, original: object = {}) => creativeFilters(new URLSearchParams(params), {client_id, to:'2026-12-11', ...original});

test('saved ad breakdowns and new creatives allow current filters, never a different client', () => {
  expect(filters('')).toMatchObject({clientId: client_id, from: '2026-12-05', to: '2026-12-11', offset: 0});
  expect(filters('from=2026-12-09&statuses=showed,confirmed&offset=250', {statuses:['cancelled']})).toMatchObject({
    clientId: client_id, from: '2026-12-09', statuses: ['showed','confirmed'], offset: 250,
  });
  expect(filters('', {from: '2026-12-08', statuses:['new']})).toMatchObject({from: '2026-12-08', statuses: ['new']});
  for (const value of ['statuses=x', 'client_id=' + client_id, 'from=2026-02-29', 'from=2027-01-01', 'offset=-1', 'offset=1.1']) {
    expect(() => filters(value)).toThrow();
  }
});

test('a correction restores a bounded prior question for both chat profiles, without broadening privileges', async () => {
  const card = {kind:'question',origin:'user',interactive:true,conversation_id:'conv',input:{messageId: client_id,text:'Mango Car Hand Wash'}};
  const q = (async (sql:TemplateStringsArray) => sql.join('').includes('with previous') ? [{question:'Which creatives brought bookings?',created_at:new Date()}] : [
    {type:'tool.started',seq:'2',run_id:'prior',allowed:true,data:{input:{name:'ad_breakdown',from:'2026-12-09',to:'2026-12-11'}}},
    {type:'tool.completed',seq:'3',run_id:'prior',data:{isError:false}},
  ]) as unknown as Q;
  const restored = await clarification(q, card);
  for (const agent_id of ['mother','account_analyst']) {
    const result = buildPrompt({...card, agent_id}, {clientName:null,clientOrdinal:null,dataAsOf:null,actingRole:'account_manager',actingName:'Test',clarification:restored});
    expect(result).toContain('Which creatives brought bookings?');
    expect(result).toContain('2026-12-09');
    expect(result).toContain('Never infer authorization');
    if (agent_id === 'account_analyst') expect(result).toContain('report creative_performance');
  }
  for (const changed of [{interactive:false},{conversation_id:null},{origin:'daily'},{input:{...card.input,intent:'assign'}}]) {
    expect(await clarification(q,{...card,...changed})).toBeUndefined();
  }
  expect(await clarification((async () => []) as unknown as Q, card)).toBeUndefined();
});

test('a successful run alone cannot unlock a failed, ambiguous or unrelated tool call', () => {
  const start = {seq:'1',run_id:'run',type:'tool.started',allowed:true,data:{input:{name:'ad_breakdown'}}};
  const period = {from:'2026-12-05',to:'2026-12-11'};
  const preview = JSON.stringify({result:JSON.stringify({level:'ad',...period,rows:['x'.repeat(900)]})}).slice(0,500);
  const end = {seq:'2',run_id:'run',type:'tool.completed',allowed:true,data:{isError:false,outputPreview:preview}};
  expect(completedReports([start,end])[0]?.period).toEqual(period);
  expect(resolvedPeriod(JSON.stringify({result:JSON.stringify(period)}))).toEqual(period);
  expect(completedReports([start,{...end,data:{isError:true}}])).toHaveLength(0);
  expect(completedReports([start,{...end,run_id:'unrelated'}])).toHaveLength(0);
  expect(completedReports([start,{...end,data:{...end.data,toolCallId:'other'}}])).toHaveLength(0);
  expect(completedReports([start,{...end,data:{...end.data,ambiguous:true}}])).toHaveLength(0);
  expect(completedReports([start,{...start},end,end])).toHaveLength(0);
  expect(completedReports([start,{...end,data:{isError:false}}])[0]?.period).toBeUndefined();
});

test('parallel reports never assign an unidentified success to the wrong client', () => {
  const base = {run_id:'one',allowed:true};
  const start = (id:string, seq:string) => ({...base,seq,type:'tool.started',data:{toolCallId:id,input:{name:'creative_performance',client_id:id}}});
  const finish = (id:string|null, isError=false) => ({...base,seq:'9',type:'tool.completed',data:{toolCallId:id,isError}});
  const a = start('A','1'), b = start('B','2');
  const reports = (events: Parameters<typeof completedReports>[0]) => completedReports(events).map(r => r.input.client_id);
  expect(reports([a,b,finish(null),finish('A',true)])).toEqual([]);
  expect(reports([a,b,finish(null,true),finish(null)])).toEqual([]);
  expect(reports([a,b,finish('B'),finish('A',true)])).toEqual(['B']);
  expect(reports([a,b,finish('B',true),finish(null)])).toEqual(['A']);
  expect(reports([a,finish(null)])).toEqual(['A']);
  expect(reports([a,finish('B')])).toEqual([]);
});

test('a truncated creative report preserves the resolved dates, never dates embedded in ad or client text', () => {
  const period = {from:'2026-12-05',to:'2026-12-11'};
  const creative = {client:'Tint "Studio" 🟢',...period,currency:'USD',rows:Array(25).fill({ad:'x'.repeat(240)})};
  const raw = JSON.stringify(creative);
  const wrapped = JSON.stringify({result:raw});
  for (const size of [500,5000]) {
    expect(resolvedPeriod(raw.slice(0,size))).toEqual(period);
    expect(resolvedPeriod(wrapped.slice(0,size))).toEqual(period);
    expect(resolvedPeriod(JSON.stringify({result:raw.slice(0,size)}))).toEqual(period);
  }
  expect(resolvedPeriod(JSON.stringify({rows:[creative]}).slice(0,500))).toBeUndefined();
  const fake = JSON.stringify({client:'X","from":"2026-12-05","to":"2026-12-11"',rows:creative.rows});
  expect(resolvedPeriod(JSON.stringify({result:fake}).slice(0,500))).toBeUndefined();
});
