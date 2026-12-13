import { deepStrictEqual, doesNotMatch, match, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { separatesDmLeads } from '@koup-agents/contracts';
import { ChatWorkflowAction, ReportingRulesAction } from './Composer';
import { parseCommand } from './commands';

const NOTE = 'When I say ‘do daily analysis’, compare yesterday’s bookings with the previous day, check cancellations, and suggest one action.';
const action = (text: string, disabled = false) => renderToStaticMarkup(<ChatWorkflowAction text={text} disabled={disabled} onOpen={() => {}} />);

test('the Owner workflow action describes the local draft and waits for plain text', () => {
  const html = action(NOTE);
  match(html, /<button type="button"[^>]*title="Make a chat workflow\. Your note stays in the local chat draft\."[^>]*aria-label="Turn this note into a chat workflow"/);
  doesNotMatch(html, /href=|disabled=""/);
  doesNotMatch(html, /daily analysis/, 'the note is not echoed into the control');
  for (const html of [action(''), action('   '), action('/teach ' + NOTE), action('/suggest x'), action(NOTE, true)]) match(html, /disabled=""/);
});

test('opening the editor hands over a trimmed copy and leaves the draft to the composer', () => {
  let opened: string | null = null;
  const el = ChatWorkflowAction({ text: `  ${NOTE}\n`, disabled: false, onOpen: t => { opened = t; } });
  (el.props as { onClick: () => void }).onClick();
  strictEqual(opened, NOTE);
});

test('ordinary send, /teach, /suggest, Report defaults and personal corrections keep their routes', () => {
  const scope = { clients: [], clientId: '', agentId: 'mother' as never };
  deepStrictEqual(parseCommand(NOTE, scope), null, 'the note sent normally stays an ordinary ask');
  deepStrictEqual(parseCommand('/teach ' + NOTE, scope), { href: '/settings/personal?teach=', coaching: NOTE });
  deepStrictEqual(parseCommand('/suggest ' + NOTE, scope), { href: '/settings/personal?suggest=&agent=mother', coaching: NOTE });
  strictEqual(separatesDmLeads(NOTE), false);
  match(renderToStaticMarkup(<ReportingRulesAction text={NOTE} disabled={false} onOpen={() => {}} />), /aria-label="Turn this note into reporting defaults"/);
});
