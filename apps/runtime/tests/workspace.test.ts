import { test, expect } from 'bun:test';
import { BOOKING_STATUSES } from '@koup-agents/contracts';
import { workspaceRequest } from '../src/workspace';
import { completedReports, resolvedPeriod } from '../src/report-events';
import { buildPrompt } from '../src/prompt';
import { recentReports } from '../src/clarification';
import type { Q } from '../src/db';

test('follow-ups retain paid campaign filters and dates while payments never grant record access',async()=>{
  const client_id=crypto.randomUUID();
  const base={allowed:true,run_id:'a'};
  const period={from:'2026-12-05',to:'2026-12-11'};
  const start={...base,seq:'23',type:'tool.started',data:{input:{client_id,name:'ad_breakdown',level:'campaign',statuses:['showed']}}};
  const end={...base,seq:'24',type:'tool.completed',data:{isError:false,reportPeriod:period}};
  const payments={...start,seq:'25',data:{input:{client_id,name:'square_payments'}}};
  const events=[start,end,payments,{...end,seq:'26'}];
  expect(completedReports(events).map(r=>r.seq)).toEqual([23]);
  const query=(async()=>events) as unknown as Q;
  const card={kind:'question',origin:'user',created_at:new Date(),conversation_id:'c',client_id};
  const refs=await recentReports(query,card);
  expect(refs).toMatchObject([{name:'square_payments',...period},{level:'campaign',statuses:['showed'],...period}]);
  expect(await recentReports(query,{...card,client_scope:[]})).toEqual([]);
  const unfiltered = {...start,data:{input:{client_id,name:'ad_breakdown',offset:20,limit:10}}};
  const page = (async()=>[unfiltered,end]) as unknown as Q;
  expect(await recentReports(page,card)).toMatchObject([{...period,level:'ad',statuses:[...BOOKING_STATUSES],limit:10,offset:20}]);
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
  const query=(async()=>events) as unknown as Q;
  const refs=await recentReports(query,{kind:'question',origin:'user',created_at:new Date(),conversation_id:'c',client_id});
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

test('upload and booking instructions reach both personal and specialist chat prompts',()=>{
  for (const agent_id of ['mother','account_analyst','meta_manager']){
    const prompt=buildPrompt({kind:'question',agent_id,origin:'user',input:{text:'Add KPIs'}},{
      clientName:null,clientOrdinal:null,actingRole:'account_manager',actingName:'Test',dataAsOf:null,
      recentReports:[{reportNumber:85,client_id:'a',name:'booking_breakdown',dimension:'day'}],
    });
    for (const term of ['creative_uploads','booking_breakdown','update_of','85','Agent 1']) expect(prompt).toContain(term);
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
