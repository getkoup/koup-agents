import {test} from 'node:test';
import {deepStrictEqual as equal} from 'node:assert/strict';
import type { Message } from '@koup-agents/contracts';
import { display, connectAnswers, reportLinks } from './workspaceModel';
import { rowTargets } from './rowTargets';
import { isHistoricalUpload } from './artifactProse';
import { answerArtifacts, creativeEvents } from './artifacts';
import type { RunView } from './runs';

function run(seq:number,client_id='a',update_of?:number):RunView {
  return {runId:'r'+seq,cardId:'c',agentName:'Test',agentId:'account_analyst',status:'done',model:'',seq,text:'',routes:[],
    tools:[{key:'k',name:'report',seq,toolCallId:null,status:'done',input:{name:'booking_breakdown',client_id,update_of}}],messageId:'m'+seq};
}
const msg=(id:string):Message=>({role:'assistant',conversationId:'conv',cardId:'c',authorUserId:null,agentId:'account_analyst',
  content:'Bookings',id,runId:'r'+id,createdAt:'2026-12-12T00:00:00Z'});
test('reopening an artifact applies only successful revisions for the same client',()=>{
  const reports=[run(1),run(2,'a',1),run(3,'b',1),run(4,'a',1)];
  reports[3].tools[0].ambiguous=true;
  const messages=reports.map(r=>msg(r.messageId!));
  const result=connectAnswers(answerArtifacts(messages,'conv'),new Map(reports.map(r=>[r.messageId!,r])),messages);
  equal(result.get('m1')?.revision?.links[0].seq,2);
  equal(result.get('m1')?.selection?.links[0].seq,1);
  equal(result.get('m1')?.message.content,'Bookings');
  equal(result.get('m4')?.selection,undefined);
  equal(reportLinks({...run(1),status:'failed'}),[]);
});
test('matching a row never guesses the client across a multi-client report',()=>{
  const links=[...reportLinks(run(1)),...reportLinks(run(2,'b'))];
  const name=(id:string)=>id==='a'?'First':'Other';
  const targets=(group:string,label:string,all=links)=>rowTargets('conv',all,[group,'Bookings'],[label,'3'],name,1);
  equal(targets('Client','Other')[0]?.path,'/conversations/conv/reports/2');
  equal(targets('Client','All'),[]);
  equal(targets('Status','New'),[]);
  equal(targets('Source','DM lead',links.slice(0,1))[0]?.filters.key,'dm lead');
  equal(targets('Source','Unlabeled',links.slice(0,1))[0]?.filters.key,'');
});

test('a reformatted daily fact table keeps evidence only for the exact same saved dates',()=>{
  const prior=run(1);
  const from='2026-12-09',to='2026-12-11';
  prior.tools[0].input={name:'client_summary',client_id:'a',from,to};
  const later=run(2);
  later.tools[0].name='query_data';
  const messages=[msg('m1'),msg('m2')];
  for (const end of [to,'2026-12-10']) {
    later.tools[0].input={view:'daily_bookings',filters:[{column:'metric_date',op:'between',value:[from,end]}]};
    const result=connectAnswers(answerArtifacts(messages,'conv'),new Map([['m1',prior],['m2',later]]),messages);
    equal(result.get('m2')?.selection?.links[0].seq,end===to?1:undefined);
  }
});

test('a chain of three edits updates the first artifact and leaves the earlier row tied to its original evidence',()=>{
  const reports=[run(1),run(2,'a',1),run(3,'a',2),run(4,'a',3)];
  for (const r of reports) {
    const date='2026-01-0'+r.seq;
    r.tools[0].input={...r.tools[0].input as object,from:date,to:date};
  }
  const messages=reports.map(r=>msg(r.messageId!));
  const root=connectAnswers(answerArtifacts(messages,'conv'),new Map(reports.map(r=>[r.messageId!,r])),messages).get('m1')!;
  equal(root.revision?.links[0].seq,4);
  equal(rowTargets('conv',root.selection!.links,['Bookings'],['2'],()=>undefined)[0].path,'/conversations/conv/reports/1');
  equal(root.selection!.links[0].period,'2026-01-01 – 2026-01-01');
  equal(root.revision?.links[0].period,'2026-01-04 – 2026-01-04');
});
test('creative reports are addressable without keywords, and revisions select the updated creative event',()=>{
  const reports=[run(1),run(2,'a',1),run(3,'a',2)];
  reports[0].tools[0].input={name:'creative_performance',client_id:'a'};
  reports[2].tools[0].input={name:'creative_performance',client_id:'a',update_of:2};
  const messages=reports.map(r=>({...msg(r.messageId!),content:'Spend by ad'}));
  const root=connectAnswers(answerArtifacts(messages,'conv'),new Map(reports.map(r=>[r.messageId!,r])),messages).get('m1')!;
  equal(creativeEvents(reports[0],root.creativeUpdates).map(l=>l.seq),[3]);
  equal(root.revision?.links[0].seq,2);
  equal(root.selection?.links[0].seq,1);
});
test('source labels are always plain strings',()=>{
  for(const value of ['__proto__','constructor','toString','dm']) equal(typeof display(value,'source'),'string');
});

test('editing one creative period preserves another for the same client',()=>{
  const original=run(1);
  original.tools[0].input={name:'creative_performance',client_id:'a',to:'2026-01-01'};
  original.tools.push({...original.tools[0],seq:2,input:{name:'creative_performance',client_id:'a',to:'2026-01-02'}});
  const revision=run(3);
  revision.tools[0].input={name:'creative_performance',client_id:'a',to:'2026-01-03',update_of:1};
  const messages=[msg('m1'),msg('m3')];
  const root=connectAnswers(answerArtifacts(messages,'conv'),new Map([['m1',original],['m3',revision]]),messages).get('m1')!;
  equal(creativeEvents(original,root.creativeUpdates).map(l=>l.seq),[3,2]);
});

test('replacing one booking period through repeated edits preserves the other period',()=>{
  const original=run(1);
  original.tools[0].input={name:'booking_breakdown',client_id:'a',to:'2026-01-01'};
  original.tools.push({...original.tools[0],seq:2,input:{name:'booking_breakdown',client_id:'a',to:'2026-01-02'}});
  const reports=[original,run(3,'a',1),run(4,'a',3)];
  const messages=reports.map(r=>msg(r.messageId!));
  const root=connectAnswers(answerArtifacts(messages,'conv'),new Map(reports.map(r=>[r.messageId!,r])),messages).get('m1')!;
  equal(root.revision?.links.map(l=>l.seq),[4,2]);
  equal(root.selection?.links.map(l=>l.seq),[1,2]);
});
test('a revised creative drives booking dates alongside an untouched upload component',()=>{
  const original=run(1);
  original.tools[0].input={name:'creative_uploads',client_id:'a'};
  original.tools.push({...original.tools[0],seq:2,input:{name:'creative_performance',client_id:'a',to:'2026-01-02'}});
  const revision=run(3);
  revision.tools[0].input={name:'creative_performance',client_id:'a',to:'2026-01-03',update_of:2};
  const messages=[msg('m1'),msg('m3')];
  const root=connectAnswers(answerArtifacts(messages,'conv'),new Map([['m1',original],['m3',revision]]),messages).get('m1')!;
  equal(root.revision?.links.map(l=>l.seq),[1,3]);
  equal(root.revision?.kind,'tasks');
  equal(creativeEvents(original,root.creativeUpdates).map(l=>l.seq),[3]);
});
test('a compound or ambiguous row never links to a broader set of records',()=>{
  const links=reportLinks(run(1));
  equal(rowTargets('conv',links,['Source','Service','Bookings'],['DM','PPF','4'],()=>undefined),[]);
  equal(rowTargets('conv',links,['Day','Bookings'],['Friday','4'],()=>undefined),[]);
});

test('prose stays a message while record lists render without a Markdown table',()=>{
  const plain=msg('m1'), list=msg('m2'),r=run(2);
  plain.content='Good morning, how can I help?';
  list.content='Here are the contacts created last week.';
  r.tools[0].input={name:'record_list',entity:'contact',client_id:'a'};
  const messages=[plain,list];
  const result=connectAnswers(answerArtifacts(messages,'conv'),new Map([['m2',r]]),messages);
  equal([...result.keys()],['m2']);
  equal(result.get('m2')?.selection?.kind,'records');
  equal(result.get('m2')?.selection?.links[0].entity,'contact');
});
test('a campaign comparison never draws the general booking or upload panel',()=>{
  const r=run(1);
  r.tools[0].input={name:'ad_breakdown',level:'campaign',client_id:'a'};
  const m=msg('m1');
  m.content='| Campaign | Bookings |\n| --- | ---: |\n| Spring | 3 |';
  const result=connectAnswers(answerArtifacts([m],'conv'),new Map([['m1',r]]),[m]);
  equal(result.get('m1')?.selection?.hideDeck,true);
  equal(creativeEvents(r),[]);
});

test('a request for just the total gets a written reply even if the agent consulted a report',()=>{
  const m=msg('m1'),prompt={...msg('u1'),role:'user' as const,content:'How many bookings? Just the number.'};
  m.content='There were 8 bookings on January 1.';
  const messages=[prompt,m];
  equal(connectAnswers(answerArtifacts(messages,'conv'),new Map([['m1',run(1)]]),messages).size,0);
});
test('a campaign revision cannot reopen the ad-level explorer',()=>{
  const r=run(1);
  r.tools[0].input={name:'ad_breakdown',client_id:'a',level:'ad'};
  equal(creativeEvents(r,[{...reportLinks(r)[0],seq:2,level:'campaign',rootSeq:1}]),[]);
});

function advertisingAnswer(prompt:string, name:string,level?:string,mixed=false) {
  const r=run(1);
  r.tools[0].input={name,level,client_id:'a'};
  if (mixed) r.tools.push({...r.tools[0],seq:2,input:{name:'client_summary',client_id:'a'}});
  const messages=[{...msg('u1'),role:'user' as const,content:prompt},msg('m1')];
  const selection=connectAnswers(answerArtifacts(messages,'conv'),new Map([['m1',r]]),messages).get('m1')?.selection;
  return {selection,entries:creativeEvents(r)};
}
test('verified advertising tools take precedence over generic bookings and negated upload wording',()=>{
  for (const name of ['creative_performance','ad_breakdown']) {
    const {selection,entries}=advertisingAnswer('Compare ads by bookings and spend',name,name==='ad_breakdown'?'ad':undefined);
    equal(selection?.hideDeck,true);
    equal(selection?.historical,false);
    equal(entries.map(e=>e.seq),[1]);
  }
  for (const prompt of ['Compare all campaigns, no uploads','Campaigns without the upload queue','Compare campaigns by bookings, not pending uploads']) {
    const {selection,entries}=advertisingAnswer(prompt,'ad_breakdown','campaign',true);
    equal(isHistoricalUpload(selection),false);
    equal(selection?.hideDeck,true);
    equal(entries,[]);
  }
});
test('mixed legacy runs preserve the scoped Mango task and KPI requests independently',()=>{
  const tasks=advertisingAnswer('Why not add KPIs? Did you not check the agent tax manager?','creative_performance',undefined,true);
  equal(isHistoricalUpload(tasks.selection),true);
  equal(isHistoricalUpload(advertisingAnswer('Ads pending to be uploaded','ad_breakdown','ad',true).selection),true);
  equal(isHistoricalUpload(advertisingAnswer('All the ads are pending to be uploaded for Mango', 'creative_performance').selection),true);
  equal(isHistoricalUpload(advertisingAnswer('Compare ads waiting to be uploaded versus active ads', 'creative_performance').selection),false);
  const kpi=advertisingAnswer('Add KPI in the same artifact','creative_performance',undefined,true);
  equal(kpi.selection?.hideDeck,false);
  equal(kpi.selection?.links[0].name,'client_summary');
  equal(isHistoricalUpload(kpi.selection),false);
});
