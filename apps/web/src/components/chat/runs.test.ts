import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import type { Message } from '@koup-agents/contracts';
import { applyEvent, bookingSourceLabel, directAnswerLabel, emptyChat, isLive, settleReplay, type ChatState } from './runs';

function start(state: ChatState, id: string, seq: number) {
  const started = applyEvent(state, {
    type: 'run.started', runId: id, cardId: 'card-' + id, agentId: 'account_analyst', agentName: 'Analyst', model: 'test',
  }, seq);
  return applyEvent(started, { type: 'tool.started', runId: id, name: 'report', input: {}, toolCallId: 'tool-' + id }, seq + 1);
}

test('a failed run stops its spinner without disturbing another instance of the same specialist', () => {
  const parallel = start(start(emptyChat, 'a', 1), 'b', 3);
  const failed = applyEvent(parallel, { type: 'run.failed', runId: 'a', error: 'cancelled' }, 5);
  equal(failed.runs.a.tools[0].status, 'interrupted');
  equal(failed.runs.b.tools[0].status, 'running');
  equal(isLive(failed), true);
  const complete = applyEvent(failed, {
    type: 'tool.completed', runId: 'b', name: 'report', toolCallId: 'tool-b', durationMs: 12, isError: false, outputPreview: 'Ready',
  }, 6);
  const finished = applyEvent(complete, { type: 'run.completed', runId: 'b', messageId: 'm', durationMs: 20, tokens: null }, 7);
  equal(finished.runs.b.tools[0].outputPreview, 'Ready');
  equal(finished.runs.b.tools[0].status, 'done');
  equal(isLive(finished), false);
});

test('replay only settles abandoned runs before the server snapshot', () => {
  const history = start(start(start(emptyChat, 'old', 1), 'active', 3), 'new', 5);
  const state = settleReplay(history, new Set(['active']), 4);
  equal(state.runs.old.tools[0].status, 'interrupted');
  equal(state.runs.active.tools[0].status, 'running');
  equal(state.runs.new.tools[0].status, 'running');
});

test('replaying a handoff keeps both active specialists live', () => {
  const pair = start(start(emptyChat, 'analyst', 1), 'sales', 3);
  const replay = settleReplay(pair, new Set(['analyst', 'sales']), 4);
  equal(replay.runs.analyst.status, 'running');
  equal(replay.runs.sales.status, 'running');
});

test('Activity names the GHL read only on a completed run with a verified booking period', () => {
  const runId = 'bookings';
  const start = applyEvent(emptyChat, { type:'run.started', runId, cardId:'q', agentId:'mother', agentName:'Mira', model:'test' }, 1);
  const tool = { runId, name:'booking_counts', toolCallId:'booking' };
  const pending = applyEvent(start, { ...tool, type:'tool.started', input:{} }, 2);
  const completed = { ...tool, type:'tool.completed' as const, isError:false, durationMs:20, outputPreview:'',
    reportPeriod:{from:'2026-10-01',to:'2026-10-02',timezone:'UTC'} };
  const finish = (s: ChatState) => applyEvent(s, { type:'run.completed', runId, messageId:'answer', durationMs:30, tokens:null }, 4);
  const read = applyEvent(pending, completed, 3);
  equal(bookingSourceLabel(read.runs[runId]), undefined);
  equal(bookingSourceLabel(finish(read).runs[runId]), 'Read GHL booking data');
  equal(directAnswerLabel(finish(read),finish(read).runs[runId]), undefined);
  equal(bookingSourceLabel(finish(pending).runs[runId]), undefined);
  equal(bookingSourceLabel(applyEvent(read, { type:'run.failed', runId, error:'stopped' }, 4).runs[runId]), undefined);
  for (const change of [{ isError:true }, { ambiguous:true }, { reportPeriod:undefined }, { toolCallId:'unmatched' }]) {
    equal(bookingSourceLabel(finish(applyEvent(pending, { ...completed, ...change }, 3)).runs[runId]), undefined);
  }
});

const question: Message = {id:'q',conversationId:'chat',role:'user',authorUserId:'person',content:'2 + 2?',
  cardId:null,agentId:null,runId:null,createdAt:'2026-12-12T10:00:00Z'};
const answer: Message = {...question,id:'a',role:'assistant',authorUserId:null,content:'It is 4.',
  cardId:'card',agentId:'mother',runId:'math',createdAt:'2026-12-12T10:00:01Z'};
const begun = {type:'run.started' as const,runId:'math',userMessageId:'q',cardId:'card',
  agentId:'mother' as const,agentName:'Mira',model:'test'};
const completed = {type:'run.completed' as const,runId:'math',messageId:'a',durationMs:20,tokens:null};
const label = (s:ChatState) => directAnswerLabel(s,s.runs.math);
function writing(messages: Message[] = [question], gap = 0) {
  const started = applyEvent({...emptyChat,messages},begun,2);
  const first = applyEvent(started,{type:'text.delta',runId:'math',text:'It is '},3);
  return applyEvent(first,{type:'text.delta',runId:'math',text:'4.'},4+gap);
}
const delivered = (s:ChatState, message = answer, seq = 5) => applyEvent(s,{type:'message.created',message},seq);
const finish = (s:ChatState, seq = 6) => applyEvent(s,completed,seq);

test('earlier activity describes a delivered direct answer on both live receipt and transcript replay', () => {
  for (const messages of [[question],[question,answer]]) {
    const partial = writing(messages);
    equal(label(partial),undefined);
    equal(label(delivered(partial)),undefined);
    equal(label(finish(delivered(partial))),'Answered directly');
    equal(label(finish(partial)),undefined);
  }
  equal(label(finish(delivered(writing([question],1),answer,6),7)),undefined);
  equal(label(finish(delivered(writing()),7)),undefined);
  equal(label(finish(delivered(writing([])))),undefined);
  for (const patch of [{content:''},{content:'(no answer)'},{content:'4'},{agentId:null},
    {runId:null},{cardId:'other'},{conversationId:'other'},{role:'system' as const}]) {
    equal(label(finish(delivered(writing(),{...answer,...patch}))),undefined);
  }
  for (const patch of [{messageId:null},{messageId:'other'},{artifactSaved:true},{artifactSaved:false}]) {
    equal(label(applyEvent(delivered(writing()),{...completed,...patch},6)),undefined);
  }
});

test('failed, interrupted, tool-backed, routed and handed-off answers never claim direct delivery', () => {
  const direct = finish(delivered(writing()));
  const route = {type:'route' as const,runId:'math',fromAgentId:'mother' as const,toAgentId:'account_analyst' as const,cardId:'child'};
  equal(label(applyEvent(direct,{type:'run.failed',runId:'math',error:'stopped'},7)),undefined);
  equal(label(finish(delivered(settleReplay(writing(),new Set(),4)))),undefined);
  equal(label(applyEvent(direct,route,7)),undefined);
  equal(label(applyEvent(direct,{type:'tool.started',runId:'math',name:'report',toolCallId:'t',input:{}},7)),undefined);
  equal(label(applyEvent(direct,{type:'tool.completed',runId:'math',name:'propose_change',toolCallId:null,
    isError:true,outputPreview:'',durationMs:1},7)),undefined);
  const parent = applyEvent(direct,{...begun,runId:'parent',cardId:'parent-card'},7);
  equal(label(parent),undefined);
  const unlinked = applyEvent(direct,{...begun,runId:'parent',cardId:'parent-card',userMessageId:undefined},7);
  equal(label(applyEvent(unlinked,{...route,runId:'parent',cardId:'card'},8)),undefined);
});
