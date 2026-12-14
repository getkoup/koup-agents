import { test, expect } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { workspaceRequest } from '../src/workspace';
import { completedReports, resolvedPeriod } from '../src/report-events';
import { renderTurnContext } from '../src/prompt/turn-context';
import { promptInput } from './prompt-input';
import { recentReports } from '../src/clarification';
import { runTool, serialize } from '../../../packages/mcp/src/tools';
import { client, reportFixture } from '../../../packages/mcp/test/report-fixture';

test('a serialized 92-day booking comparison preserves both dates and clock in a truncated tool preview', async () => {
  const f = await reportFixture();
  try {
    await f.setup("update app.client_roster set name=repeat('Mango',5000)");
    const dates = {from:'2025-01-01',to:'2025-04-02'};
    const input = {name:'booking_counts',client_id:client,...dates,compare:'previous_period'} as const;
    const text = serialize(await runTool(f.tx,'report',input));
    expect(text.length).toBeLessThanOrEqual(20_000);
    const report = JSON.parse(text);
    expect(report.rows).toHaveLength(92);
    expect(report.truncated).toBeUndefined();
    expect(report.baseline.rows).toBeUndefined();
    const expected = {...dates,timezone:'America/New_York',compare:{from:'2024-10-01',to:'2024-12-31'}};
    const base = {allowed:true,run_id:'a'};
    const start = {...base,seq:'1',type:'tool.started',data:{name:'report',input}};
    for (const preview of [text, text.slice(0,500), JSON.stringify({result:text}).slice(0,500)]) {
      expect(resolvedPeriod(preview,true)).toEqual(expected);
      const end = {...base,seq:'2',type:'tool.completed',data:{name:'report',isError:false,outputPreview:preview}};
      expect(recentReports(completedReports([start,end],true))).toEqual([
        {name:'booking_counts',client_id:client,reportNumber:1,...expected},
      ]);
    }
  } finally { await f.db.close(); }
},20_000);

test('follow-ups retain paid campaign filters and dates while payments never grant record access',async()=>{
  const client_id=crypto.randomUUID();
  const base={allowed:true,run_id:'a'};
  const period={from:'2026-12-05',to:'2026-12-11'};
  const start={...base,seq:'23',type:'tool.started',data:{input:{client_id,name:'ad_breakdown',level:'campaign',statuses:['showed']}}};
  const end={...base,seq:'24',type:'tool.completed',data:{isError:false,reportPeriod:period}};
  const payments={...start,seq:'25',data:{input:{client_id,name:'square_payments'}}};
  const events=[start,end,payments,{...end,seq:'26'}];
  expect(completedReports(events).map(r=>r.seq)).toEqual([23]);
  const refs=recentReports(completedReports(events,true));
  expect(refs).toMatchObject([{name:'square_payments',...period},{level:'campaign',statuses:['showed'],...period}]);
  const unfiltered = {...start,data:{input:{client_id,name:'ad_breakdown',offset:20,limit:10}}};
  expect(recentReports(completedReports([unfiltered,end],true))).toMatchObject([{...period,level:'ad',statuses:[...BOOKING_STATUSES],limit:10,offset:20}]);
  expect(completedReports([{...start,data:{input:{...start.data.input,statuses:['irrelevant']}}},end])).toHaveLength(0);
});

test('Sales context keeps filters and snapshot semantics without becoming a detail source',async()=>{
  const client_id = crypto.randomUUID();
  const dates = {from:'2026-12-01',to:'2026-12-10'};
  const runs = ['speed_to_lead','appointment_outcomes','stuck_opportunities'];
  const events = runs.flatMap((name,i)=>{
    const input = {name,client_id,...(i===2?{stale_days:15}:dates)};
    return [
      {seq:String(2*i+1),run_id:name,type:'tool.started',allowed:true,data:{input}},
      {seq:String(2*i+2),run_id:name,type:'tool.completed',allowed:true,data:{isError:false,reportPeriod:dates}},
    ];
  });
  expect(completedReports(events)).toEqual([]);
  const refs=recentReports(completedReports(events,true));
  expect(refs).toMatchObject([{name:'stuck_opportunities',stale_days:15},{name:'appointment_outcomes',...dates},{name:'speed_to_lead',...dates}]);
  expect(refs?.[0]).not.toHaveProperty('from');
  expect(completedReports([{...events[4]!,data:{input:{name:'stuck_opportunities',stale_days:-2}}},events[5]!],true)).toEqual([]);
});

test('record filters cannot select a client, widen a booking period or supply arbitrary grouping',()=>{
  const parse=(s:string)=>workspaceRequest(new URLSearchParams(s));
  for(const invalid of ['kind=tasks&client_id=x','kind=bookings&from=2026-10-01','kind=tasks&dimension=status',
    'kind=tasks&offset=-10','kind=bookings&unlabeled=1&key=test&mode=rows','kind=bookings&dimension=title',
    'kind=bookings&task=x','kind=bookings&key=x']){
    expect(()=>parse(invalid)).toThrow();
  }
  expect(parse('kind=bookings&mode=rows&unlabeled=1')).toMatchObject({key:'',dimension:'source',offset:0});
  expect(parse('kind=tasks&mode=rows&key=in_queue&offset=20')).toMatchObject({key:'in_queue',dimension:'stage',offset:20});
});

test('only a successful in-scope event binds the report, independent of update_of',()=>{
  const base={allowed:true,run_id:'x'};
  const start={...base,seq:'7',type:'tool.started',data:{input:{name:'booking_breakdown',update_of:9,client_id:'a'}}};
  const period={from:'2026-12-05',to:'2026-12-11'};
  const end={...base,seq:'8',type:'tool.completed',data:{isError:false,reportPeriod:period}};
  expect(completedReports([start,end])[0]).toMatchObject({seq:7,period,input:{client_id:'a'}});
  expect(completedReports([{...start,allowed:false},end])).toHaveLength(0);
  expect(completedReports([start,{...end,data:{...end.data,ambiguous:true}}])).toHaveLength(0);
  expect(completedReports([start,{...end,data:{isError:true}}])).toHaveLength(0);
  expect(completedReports([{...start,data:{input:{name:'creative_uploads'}}},end])[0]?.period).toBeUndefined();
  expect(resolvedPeriod(JSON.stringify({client:'Sample',...period,name:'booking_breakdown',rows:'x'.repeat(10000)}).slice(0,500))).toEqual(period);
});

// The upload and booking how-to wording left the prompt (W4): describe_data and the knowledge store carry it.
// What still reaches every chat agent is the access-checked report reference, in the turn context.
test('recent report references reach both personal and specialist chat prompts',()=>{
  const refs=[{reportNumber:85,client_id:'a',name:'booking_breakdown',dimension:'day'}];
  for (const id of ['mother','account_analyst','meta_manager']){
    const input=promptInput({agent:{id,name:id},role:id==='mother'?'coordinator':'specialist',card:{kind:'question'}});
    const l5=renderTurnContext(input,{cardId:'c',origin:'user',recentReports:refs});
    expect(l5).toContain('- Recent authorized report references (context only): '+JSON.stringify(refs));
  }
});

test('record detail requires a valid entity, reference and compatible metric filters',()=>{
  const parse=(s:string)=>workspaceRequest(new URLSearchParams(s));
  const base='kind=entity&entity=';
  for (const invalid of ['lead&metric=bookings','contact&matchName=Jane','ad&metric=leads',
      'campaign&day=2026-10-22','ad_set&source=DM','lead&source=DM','campaign&matchName=',
      'contact&client_id=foreign','lead&recordId=invalid','unknown','ad&statuses=confirmed']){
    expect(()=>parse(base+invalid)).toThrow();
  }
  expect(parse(base+'campaign&matchName=Spring&metric=leads')).toMatchObject({kind:'entity',entity:'campaign',metric:'leads'});
  expect(parse(base+'contact&source=Social')).toMatchObject({entity:'contact',source:'Social'});
});

test('individual and contact-source reports bind only to successful calls and keep dates from truncated results',()=>{
  const base={allowed:true,run_id:'r'};
  const period={from:'2026-01-02',to:'2026-01-09'};
  for(const name of ['record_list','lead_sources','lead_quality']){
    const input={client_id:'sample',name,...(name==='record_list'?{entity:'contact'}:{})};
    const start={...base,seq:'12',type:'tool.started',data:{input}};
    const outputPreview=JSON.stringify({...period,rows:'a'.repeat(800)}).slice(0,500);
    const end={...base,seq:'13',type:'tool.completed',data:{isError:false,outputPreview}};
    expect(completedReports([start,end])).toEqual([{seq:12,input,period}]);
    expect(completedReports([start,{...end,data:{isError:true,outputPreview}}])).toHaveLength(0);
  }
});
