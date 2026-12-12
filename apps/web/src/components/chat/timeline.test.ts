import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import type { Message, ChatTask } from '@koup-agents/contracts';
import { applyEvent, emptyChat, type ChatState } from './runs';
import { timeline } from './timeline';

const message = (id:string, role:Message['role']='user', cardId:string|null=null): Message => ({
  id,role,cardId,content:id,createdAt:'2026-12-11',conversationId:'c',agentId:null,authorUserId:null,runId:null,
});
const task: ChatTask = {userMessageId:'q1',cardId:'card',agentId:'account_analyst',runId:'a',attempts:1,
  status:'failed',canRetry:true,canRemove:false,retryAt:null};
const start = (s:ChatState,runId:string) => applyEvent(s,{type:'run.started',cardId:'card',userMessageId:'q1',runId,
  model:'test',agentId:'account_analyst',agentName:'Analyst'},s.order.length+1);
const failed = applyEvent(start({...emptyChat,messages:[message('q1'),message('old failure','system','card')]},'a'),
  {type:'run.failed',runId:'a',error:'timed out'},2);
function read(state:ChatState,tasks:ChatTask[],retry?:string) {
  return timeline(state,tasks,false,retry).map(item=>item.kind==='message'?item.message.content:item.kind==='run'?item.run.runId:item.task.status);
}
test('a retry replaces the failed notice immediately, including on replay and after successful delivery',()=>{
  equal(read(failed,[task]),['q1','failed']);
  equal(read(failed,[task],'card'),['q1','queued']);
  equal(read(failed,[{...task,status:'queued'}]),['q1','queued']);
  const second=start(failed,'b');
  equal(read(second,[task]),['q1','b']);
  const delivered={...second,messages:[...second.messages,message('answer','assistant','card')]};
  equal(read(delivered,[task]),['q1','answer']);
  equal(read(delivered,[]),['q1','answer']);
  equal(delivered.runs.a.error,'timed out');
});
test('a slow delegated reply stays beside the question that caused it',()=>{
  const queued: ChatTask = {...task,cardId:'next',userMessageId:'q2',status:'queued',canRetry:false};
  const pending={...failed,messages:[...failed.messages,message('q2')]};
  equal(read(start(pending,'b'),[task,queued]),['q1','b','q2','queued']);
  const history={...pending,messages:[...pending.messages,message('answer','assistant','card')]};
  equal(read(history,[{...task,status:'done'},queued]),['q1','answer','q2','queued']);
  equal(read(history,[{...task,status:'done'},{...queued,status:'cancelled'}]),['q1','answer','q2','cancelled']);
});
test('a streamed user message replaces optimistic text exactly once',()=>{
  const q=message('q');
  const state=applyEvent({...emptyChat,messages:[{...q,id:'tmp-5'}]},{type:'message.created',message:q},1);
  equal(state.messages,[q]);
});
