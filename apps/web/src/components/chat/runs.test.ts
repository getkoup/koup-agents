import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import { applyEvent, emptyChat, isLive, settleReplay, type ChatState } from './runs';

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
