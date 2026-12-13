import { deepStrictEqual, doesNotMatch, match } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReportingRulesAction } from './Composer';
import { parseCommand } from './commands';

const NOTE = 'Show booking value first, then Square collections separately. Break out DM bookings.';
const action = (text: string, disabled = false) => renderToStaticMarkup(<ReportingRulesAction text={text} disabled={disabled} onOpen={() => {}} />);

test('the Owner action describes the local draft and waits for plain text', () => {
  const html = action(NOTE);
  match(html, /<button type="button"[^>]*title="Review reporting defaults\. Your note stays in the local chat draft\."[^>]*aria-label="Turn this note into reporting defaults"/);
  doesNotMatch(html, /href=/);
  doesNotMatch(html, /disabled=""/);
  doesNotMatch(html, /Show booking value/, 'the note is not echoed into the control');
  for (const html of [action(''), action('   '), action('/teach ' + NOTE), action(NOTE, true)]) match(html, /disabled=""/);
});

test('teach and suggest keep their existing personal and team routes', () => {
  const scope = { clients: [], clientId: '', agentId: 'mother' as never };
  deepStrictEqual(parseCommand('/teach ' + NOTE, scope), { href: '/settings/personal?teach=', coaching: NOTE });
  deepStrictEqual(parseCommand('/suggest ' + NOTE, scope), { href: '/settings/personal?suggest=&agent=mother', coaching: NOTE });
  deepStrictEqual(parseCommand(NOTE, scope), null, 'an ordinary ask stays an ordinary ask');
});
