import { test } from 'node:test';
import { deepStrictEqual as equal, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { answerArtifacts, artifactTimeline, noTabs } from './artifacts';
import { ArtifactBoard } from './ArtifactBoard';

test('even a single saved report has board search, with one latest marker on any board', () => {
  for (const size of [1, 2, 4, 5]) {
    const timeline = artifactTimeline(answerArtifacts(Array.from({ length: size }, (_, i) => ({
      id: String(i), role: 'assistant', conversationId: 'mine', cardId: String(i), runId: String(i),
      authorUserId: null, agentId: 'account_analyst', createdAt: '2026-12-12T10:0' + i + ':00Z',
      content: '# Report ' + i,
    })), 'mine'));
    const html = renderToStaticMarkup(<ArtifactBoard board timeline={timeline} answers={new Map()} tabs={noTabs}
      onOpen={() => { throw Error('Opening the board should not open an artifact'); }} label={() => 'Analyst'} />);
    match(html, /type="search" aria-label="Search artifacts by title or agent"/);
    equal(html.match(/>Latest</g)?.length, 1);
    equal([...html.matchAll(/>Report (\d+)</g)].map(m => m[1]), timeline.map(entry => entry.message.id));
  }
});

test('an empty board reports no saved artifacts and offers no inferred entries', () => {
  const html = renderToStaticMarkup(<ArtifactBoard board timeline={[]} answers={new Map()} tabs={noTabs}
    onOpen={() => { throw Error('No artifact should open'); }} label={() => 'Analyst'} />);
  match(html,/role="status"[^>]*>No saved artifacts/);
  match(html,/Save as artifact/);
  match(html,/\/artifact/);
  equal(html.includes('type="search"'),false);
  equal(html.includes('<li'),false);
});
