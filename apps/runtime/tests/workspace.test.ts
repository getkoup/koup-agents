import { test, expect } from 'bun:test';
import { workspaceRequest } from '../src/workspace';
import { completedReports, resolvedPeriod } from '../src/report-events';
import { buildPrompt } from '../src/prompt';

test('record filters cannot select a client, widen a booking period or supply arbitrary grouping',()=>{
  const parse=(s:string)=>workspaceRequest(new URLSearchParams(s));
  for(const invalid of ['kind=tasks&client_id=x','kind=bookings&from=2026-10-01','kind=tasks&dimension=status',
    'kind=tasks&offset=-10','kind=bookings&unlabeled=1&key=test&mode=rows','kind=bookings&dimension=title',
    'kind=bookings&task=x','kind=ad&adId=no','kind=bookings&key=x']){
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
