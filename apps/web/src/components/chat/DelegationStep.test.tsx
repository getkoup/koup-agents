import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { progressLabel } from './Activity';
import { delegationLabel, delegationsOf, DelegationStep, DelegationSteps, readSpecialistOutput } from './DelegationStep';
import type { RunView, ToolView } from './runs';

/* All values are synthetic. */
const CARD = '00000000-0000-4000-8000-0000000000d1';
const ROUTE_CARD = '00000000-0000-4000-8000-0000000000d2';
const input = { agent_id: 'account_analyst', question: 'What was Mango’s cost per booking last week?' };
const tool = (over: Partial<ToolView>): ToolView => ({ key: 'ask:0', toolCallId: 'c1', name: 'ask_specialist', input, status: 'running', ...over });
const answered = JSON.stringify({ status: 'answered', agent_id: 'account_analyst', card_id: CARD, answer: 'Cost per booking was 30.00 USD.', evidence: [], gaps: [] });

test('the output preview is read whole, or tolerantly when the runtime cut it at 500 characters', () => {
  deepStrictEqual(readSpecialistOutput(answered), { status: 'answered', answer: 'Cost per booking was 30.00 USD.', truncated: false, message: null, cardId: CARD, agentId: 'account_analyst' });
  const long = JSON.stringify({ status: 'answered', agent_id: 'account_analyst', card_id: CARD, answer: 'Line one.\n' + 'x'.repeat(600) }).slice(0, 500);
  const cut = readSpecialistOutput(long);
  strictEqual(cut.status, 'answered'); strictEqual(cut.truncated, true); strictEqual(cut.cardId, CARD);
  strictEqual(cut.answer?.startsWith('Line one.\nxxx'), true);
  deepStrictEqual(readSpecialistOutput(JSON.stringify({ status: 'pending', card_id: CARD, message: 'The Analyst is still working.' })).message, 'The Analyst is still working.');
  const unavailable = readSpecialistOutput(JSON.stringify({ status: 'unavailable', because: { code: 'NOT_PERMITTED', message: 'You cannot ask the Analyst about Pear.' } }));
  deepStrictEqual([unavailable.status, unavailable.message], ['unavailable', 'You cannot ask the Analyst about Pear.']);
  strictEqual(readSpecialistOutput(undefined).status, null);
  strictEqual(readSpecialistOutput('not json').status, null);
});

test('a Hermes result envelope is unwrapped, whole or cut short, so an answered delegation is not shown as failed', () => {
  const wrapped = JSON.stringify({ result: answered });
  deepStrictEqual(readSpecialistOutput(wrapped), readSpecialistOutput(answered));
  const inner = JSON.stringify({ status: 'answered', agent_id: 'account_analyst', card_id: CARD, answer: '**Bookings fell.**\n\n| Metric | Week |\n' + 'z'.repeat(600) });
  const cut = readSpecialistOutput(JSON.stringify({ result: inner }).slice(0, 500));
  deepStrictEqual([cut.status, cut.truncated, cut.cardId, cut.agentId], ['answered', true, CARD, 'account_analyst']);
  strictEqual(cut.answer?.startsWith('**Bookings fell.**\n\n| Metric | Week |\nzzz'), true);
  const [step] = delegationsOf([tool({ status: 'done', outputPreview: JSON.stringify({ result: inner }).slice(0, 500) })]);
  deepStrictEqual([step!.state, delegationLabel(step!)], ['answered', 'Asked the Analyst']);
  const pending = readSpecialistOutput(JSON.stringify({ result: JSON.stringify({ status: 'pending', card_id: CARD, message: 'Still working.' }) }));
  deepStrictEqual([pending.status, pending.message], ['pending', 'Still working.']);
});

test('each ask_specialist call becomes one step with its state; other tools are ignored', () => {
  const steps = delegationsOf([
    tool({ key: 'q:0', name: 'query_data' }),
    tool({ key: 'a:1', status: 'running' }),
    tool({ key: 'a:2', status: 'done', outputPreview: answered }),
    tool({ key: 'a:3', status: 'done', outputPreview: JSON.stringify({ status: 'pending', card_id: CARD, message: 'Still working.' }) }),
    tool({ key: 'a:4', status: 'done', outputPreview: JSON.stringify({ status: 'unavailable', because: { code: 'PAUSED', message: 'Agents are paused.' } }) }),
    tool({ key: 'a:5', status: 'error' }),
    tool({ key: 'a:6', status: 'interrupted' }),
  ]);
  deepStrictEqual(steps.map(s => s.state), ['asking', 'answered', 'pending', 'unavailable', 'failed', 'stopped']);
  deepStrictEqual(steps.map(delegationLabel), [
    'Asking the Analyst', 'Asked the Analyst', 'Asked the Analyst · still working', 'Couldn’t ask the Analyst', 'Asking the Analyst failed', 'Stopped asking the Analyst',
  ]);
  strictEqual(steps[1].answer, 'Cost per booking was 30.00 USD.');
  strictEqual(steps[2].answer, null, 'an answer is only shown once it is finished');
});

test('a task id lost to truncation falls back to the route event', () => {
  const [d] = delegationsOf([tool({ status: 'done', outputPreview: '{"status":"answered","answer":"Partial' })], [{ fromAgentId: 'mother', toAgentId: 'account_analyst', cardId: ROUTE_CARD }]);
  strictEqual(d.cardId, ROUTE_CARD);
  strictEqual(d.truncated, true);
});

test('the step shows the question, then the internal answer and a way to open the task', () => {
  const [asking, done, pending, unavailable] = delegationsOf([
    tool({}), tool({ status: 'done', outputPreview: answered }),
    tool({ status: 'done', outputPreview: JSON.stringify({ status: 'pending', card_id: CARD, message: 'The Analyst is still working; their answer will appear in this chat when ready.' }) }),
    tool({ status: 'done', outputPreview: JSON.stringify({ status: 'unavailable', because: { code: 'NOT_PERMITTED', message: 'Not your client.' } }) }),
  ]);
  const a = renderToStaticMarkup(<DelegationStep delegation={asking} />);
  match(a, /<details/); match(a, /Asking the Analyst/); match(a, /role="status"/); match(a, /What was Mango’s cost per booking last week\?/); doesNotMatch(a, /Internal answer/);
  const b = renderToStaticMarkup(<DelegationStep delegation={done} onOpenCard={() => {}} />);
  match(b, /Asked the Analyst/); match(b, /Internal answer/); match(b, /Cost per booking was 30\.00 USD\./); match(b, /Open task/);
  doesNotMatch(renderToStaticMarkup(<DelegationStep delegation={done} />), /Open task/, 'no link without a way to open it');
  const c = renderToStaticMarkup(<DelegationStep delegation={pending} />);
  match(c, /still working/); match(c, /their answer will appear in this chat when ready/);
  const u = renderToStaticMarkup(<DelegationStep delegation={unavailable} />);
  match(u, /Couldn’t ask the Analyst/); match(u, /Not your client\./);
  strictEqual(renderToStaticMarkup(<DelegationSteps tools={[tool({ name: 'report' })]} />), '');
});

test('a cut-short answer offers the full answer when the chat can load it, and the task link otherwise', () => {
  const long = JSON.stringify({ status: 'answered', agent_id: 'account_analyst', card_id: CARD, answer: 'Start. ' + 'y'.repeat(600) }).slice(0, 500);
  const [cut] = delegationsOf([tool({ status: 'done', outputPreview: long })]);
  const withLoader = renderToStaticMarkup(<DelegationStep delegation={cut} onOpenCard={() => {}} loadFullAnswer={async () => 'full'} />);
  match(withLoader, /data-role="delegation-full"/); match(withLoader, /Show the full answer/); match(withLoader, /Open task/);
  doesNotMatch(withLoader, /Read the full answer on the task/);
  const without = renderToStaticMarkup(<DelegationStep delegation={cut} onOpenCard={() => {}} />);
  doesNotMatch(without, /Show the full answer/); match(without, /Read the full answer on the task/);
  // A complete answer needs no loader, and is rendered as Markdown: a pipe table becomes a table, not raw text.
  const table = JSON.stringify({ status: 'answered', agent_id: 'account_analyst', card_id: CARD, answer: '**Bookings fell.**\n\n| Week | Bookings |\n|---|---:|\n| Dec 7 | 3 |' });
  const md = renderToStaticMarkup(<DelegationStep delegation={delegationsOf([tool({ status: 'done', outputPreview: table })])[0]!} />);
  match(md, /<strong>Bookings fell\.<\/strong>/); match(md, /<table/); doesNotMatch(md, /\|---\|/);
  doesNotMatch(without, /<strong>|<table/);
  const [whole] = delegationsOf([tool({ status: 'done', outputPreview: answered })]);
  doesNotMatch(renderToStaticMarkup(<DelegationStep delegation={whole} loadFullAnswer={async () => 'full'} />), /Show the full answer/);
});

test('the live progress line says Mira is asking a specialist', () => {
  const run = { tools: [tool({})], text: '', agentId: 'mother' } as unknown as RunView;
  strictEqual(progressLabel(run), 'Asking a specialist');
});
