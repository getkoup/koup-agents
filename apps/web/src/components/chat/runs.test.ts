import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import { applyEvent, bookingSourceLabel, emptyChat, isLive, settleReplay, type ChatState } from './runs';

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
  equal(bookingSourceLabel(finish(pending).runs[runId]), undefined);
  equal(bookingSourceLabel(applyEvent(read, { type:'run.failed', runId, error:'stopped' }, 4).runs[runId]), undefined);
  for (const change of [{ isError:true }, { ambiguous:true }, { reportPeriod:undefined }, { toolCallId:'unmatched' }]) {
    equal(bookingSourceLabel(finish(applyEvent(pending, { ...completed, ...change }, 3)).runs[runId]), undefined);
  }
});
