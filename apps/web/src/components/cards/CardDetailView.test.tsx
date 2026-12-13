import { test } from 'node:test';
import { doesNotMatch, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Card, CardDetail, SessionInfo } from '@koup-agents/contracts';
import { CardContent, TechnicalDetails } from './CardDetailView';

const at = '2026-12-12T08:00:00Z';
const now = Date.parse(at);
const session: SessionInfo = {
  user: { id: 'user-id', handle: 'alex', displayName: 'Alex', role: 'account_manager', active: true,
    canAdmin: false, canKillSwitch: false, approvalPower: 'none' },
  persona: { name: 'Mira', instructions: '', style: 'Balanced' }, clientIds: [],
  agentLevels: { front: 1, analyst: 1, meta: 0, sales: 0, creative: 0, success: 0, liaison: 0 },
};
const card: Card = {
  id: 'question', title: 'How are bookings?', kind: 'question', origin: 'user', agentId: 'mother',
  interactive: true, status: 'running', lane: 'running', conversationId: 'chat', actingUserId: session.user.id,
  actingUserName: 'Alex', clientScope: null, clientId: null, clientName: null, changeRequestId: null,
  parentCardId: null, rootCardId: null, notBefore: null, attempts: 1, leaseExpiresAt: null, leaseOwner: 'worker:123',
  progress: 'calling_raw_tool', input: { text: 'raw-input' }, output: { text: 'raw-output' }, lastError: null,
  createdAt: at, updatedAt: at, startedAt: at, finishedAt: null,
};
const data: CardDetail = {
  card, changeRequest: null, children: [{ ...card, id: 'child', parentCardId: card.id, agentId: 'account_analyst' }],
  events: [
    { id: 1, cardId: card.id, createdAt: at, type: 'created', actorKind: 'user', actorId: session.user.id, data: { agentId: 'mother' } },
    { id: 2, cardId: card.id, createdAt: at, type: 'claimed', actorKind: 'system', actorId: 'worker:123', data: { attempt: 1 } },
    { id: 3, cardId: card.id, createdAt: at, type: 'handoff', actorKind: 'agent', actorId: 'mother', data: { child_card_id: 'child' } },
    { id: 4, cardId: card.id, createdAt: at, type: 'status', actorKind: 'agent', actorId: 'mother', data: { to: 'queued', runId: 'private-run' } },
  ],
  runs: [{ id: 'private-run', cardId: card.id, agentId: 'mother', model: 'model-id', hermesProfile: 'mother',
    status: 'running', reasoningEffort: 'high', tokens: { total: 123, input: 120, output: 3, cache_read: 0, cache_write: 0 },
    startedAt: at, finishedAt: null, exitCode: null, durationMs: null, error: null }],
};
const render = (detail = data, viewer = session) => renderToStaticMarkup(
  <CardContent data={detail} session={viewer} now={now} mine={false} actions={null} />);

test('activity card describes work and actors without exposing diagnostics by default', () => {
  const html = render();
  for (const label of ['Mira', 'Running', 'You', 'System', 'Work started', 'Handed off to Account Analyst', 'Queued']) {
    match(html, new RegExp('>' + label));
  }
  match(html, /aria-expanded="false"[^]*Technical details/);
  doesNotMatch(html, /[Mm]other|user-id|worker:123|model-id|tokens|private-run|raw-|calling_raw_tool|child_card_id|href=/);
  const failed = render({ ...data, children: [], card: { ...card, status: 'failed', lastError: 'raw-provider-error' } });
  match(failed, /Failed/);
  doesNotMatch(failed, /raw-provider-error|Account Analyst/);
});

test('the personal coordinator name is confined to the viewer’s own question and its coordinator events', () => {
  for (const other of [{ ...card, actingUserId: 'another' }, { ...card, conversationId: null },
    { ...card, origin: 'daily', kind: 'ticket' }, { ...card, origin: 'system' }, { ...card, origin: 'client_group' }] satisfies Card[]) {
    doesNotMatch(render({ ...data, card: other }), /Mira/);
  }
  doesNotMatch(render(data, { ...session, viewingAs: { id: session.user.id, displayName: 'Alex', previewId: 'preview' } }), /Mira|>You</);
  doesNotMatch(render(data, { ...session, user: { ...session.user, role: 'system' } }), /Mira/);
  match(render(data, { ...session, persona: undefined }), />My agent/);
  const specialist = render({ ...data, card: data.children[0] });
  match(specialist, /Account Analyst · on behalf of Alex/);
  match(specialist, />Mira</);
  match(render(data, { ...session, persona: { ...session.persona!, name: 'Rae' } }), />Rae/);
});

test('technical section retains related links, run diagnostics and raw detail controls', () => {
  const detail = { ...data, card: { ...card, parentCardId: 'parent', rootCardId: 'root' } };
  const html = renderToStaticMarkup(<TechnicalDetails data={detail} session={session} now={now} />);
  for (const path of ['/c/chat', '/cards/parent', '/cards/root', '/cards/child']) match(html, new RegExp('href="' + path + '"'));
  for (const label of ['Raw timeline', 'Input', 'Output', 'raw-output', 'worker:123', 'model-id', '123 tokens']) match(html, new RegExp(label));
  const drawer = renderToStaticMarkup(<TechnicalDetails data={detail} session={session} now={now} openCard={() => {}} />);
  doesNotMatch(drawer, /href="\/cards\//);
  match(drawer, /Open parent card<\/button>/);
});
