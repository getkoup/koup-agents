import { test } from 'node:test';
import { strictEqual as equal, match, doesNotMatch } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../Markdown';
import { artifactProse, isArtifactContent, isHistoricalUpload, uploadSummary } from './artifactProse';
import type { Selection } from './workspaceModel';

const table = '| Client | Leads |\n| --- | ---: |\n| First | 4 |\n| Second | 8 |';
const render = (text: string, live = false) => renderToStaticMarkup(<Markdown text={text} artifact="minimized" live={live} />);

test('ordinary conversation, short lists and inline Markdown do not qualify as documents', () => {
  for (const text of [
    'Happy to help!', 'Look for `Ads | Campaigns` in the menu.', '### Details\n\n- Hello\n- Thanks',
    'One\n\n---\n\nTwo', 'A | B\nPick either option.', 'A paragraph. '.repeat(200),
  ]) equal(isArtifactContent(text), false);
});

test('tables, code and substantial documents qualify even without linked reports', () => {
  for (const text of [
    table, '| Name |\n| :-- |\n| Sam |', 'Name | Count\n:- | -:\nFirst | 4', 'Client  Leads\nA  2\nB  3',
    '```js\nconst a = 1\n```', '~~~\ncode\n~~~', '    const x = 1;',
    '# Review\n\n' + 'One. '.repeat(100) + '\n\n## Outlook\n\n' + 'Two. '.repeat(100),
  ]) equal(isArtifactContent(text), true);
});

test('all tables and fenced code collapse, keeping multiline prose on either side and inline formatting', () => {
  const before = '**Bookings increased.**\nMost came from ads.';
  const after = 'Check the `source` field.\nDM is included.';
  const message = [before, table, 'One caveat.', '~~~text\nsecret\n\n```\n~~~', table + '\n' + after].join('\n\n');
  equal(artifactProse(message.replaceAll('\n', '\r\n')).text, [before, 'One caveat.', after].join('\n\n'));
  const html = render(message);
  match(html, /<strong>Bookings increased.<\/strong>\nMost came from ads./);
  match(html, /One caveat./);
  match(html, /Check the <code>source<\/code> field.\nDM is included./);
  doesNotMatch(html, /<table|<pre|secret|First|Download CSV/);
});

test('a table alone gets a useful introduction in both views without deriving facts', () => {
  for (const text of [table, '## Results\n\n' + table, 'Client  Leads\nFirst  4\nSecond  8']) {
    const html = render(text);
    match(html, /breakdown of leads by client/);
    doesNotMatch(html, /First|Second|12 leads|<table/);
    const inline = renderToStaticMarkup(<Markdown text={text} artifact="inline" />);
    match(inline, /breakdown of leads by client/);
    match(inline, /<table/);
  }
});

test('quoted reports and code minimize without swallowing later prose', () => {
  const quote = table.replace(/^/gm, '> ');
  equal(isArtifactContent(quote), true);
  match(render(quote), /breakdown of leads by client/);
  const code = '> ~~~js\n> alert(1)\n> ~~~\n\nThis is only an example.';
  equal(isArtifactContent(code), true);
  equal(artifactProse(code).text, 'This is only an example.');
  match(render('| Name |\n| - |\n| Sam |'), /one row/);
});

test('streaming keeps the written reply and does not instantiate table or snippet controls', () => {
  match(render(table, true), /Preparing the table/);
  const html = render('Here is the breakdown.\n\n' + table + '\n\n```js\nconst x = ', true);
  match(html, /Here is the breakdown./);
  doesNotMatch(html, /<table|<pre|First|Copy code|const x/);
  match(render('Just a reply.\nStill typing', true), /Just a reply.\nStill typing/);
});

test('a long document collapses to its opening paragraph', () => {
  const doc = '# Review\n\nThe main point.\n\n## Details\n\n' + 'Details here. '.repeat(100);
  equal(artifactProse(doc).text, 'The main point.');
});

test('only legacy upload conclusions with a replacement tracker are superseded', () => {
  const legacy: Selection = { historical: true, kind: 'tasks', links: [] };
  equal(isHistoricalUpload(legacy), true);
  equal(isHistoricalUpload({ ...legacy, historical: false }), false);
  equal(isHistoricalUpload({ ...legacy, kind: 'bookings' }), false);
  equal(isHistoricalUpload({ ...legacy, hideDeck: true }), false);
  equal(isHistoricalUpload(undefined), false);
  match(uploadSummary, /tracker.*linked/);
  match(uploadSummary, /Agent 1/);
  doesNotMatch(uploadSummary.replace('Agent 1', ''), /\d|no pending/i);
});

test('a data gap is presented as a note without modifying code or emphasized caveats', () => {
  const html = renderToStaticMarkup(<Markdown text={'DATA_GAP: Live status **unknown**.\n\n~~~\nDATA_GAP: verbatim\n~~~'} />);
  match(html, /<strong>Data note. <\/strong>Live status <strong>unknown<\/strong>/);
  match(html, /<code>DATA_GAP: verbatim/);
});

test('a one-number answer remains real text, while proper lists and code keep their meaning', () => {
  for (const live of [true,false]) {
    const number = renderToStaticMarkup(<Markdown text={'4.\n'} live={live} />);
    match(number, /<p>4\.<\/p>/);
    doesNotMatch(number, /<ol/);
  }
  match(renderToStaticMarkup(<Markdown text={'4. Fourth item\n5. Last item'} />), /<ol start="4">/);
  match(renderToStaticMarkup(<Markdown text={'~~~\n4.\n~~~'} />), /<code>4\./);
});

test('uniform daily booking counts are a plain table with surrounding prose intact', () => {
  const rows = '- Dec 9: 13 created, 1 cancelled, 12 remaining\n- Dec 10: 26 created, 3 cancelled, 23 remaining';
  const html = renderToStaticMarkup(<Markdown text={'Totals\n\n'+rows+'\n\nCounts as of yesterday.'} />);
  match(html, /Totals.*<table.*Created.*Cancelled.*Remaining.*Dec 9.*13.*12.*Dec 10.*26.*23.*Counts as of yesterday/s);
  doesNotMatch(html, /<button|View details/);
  for (const text of [rows+'\n- Not available', rows.replace('26 created', 'unknown'), '~~~\n'+rows+'\n~~~']) {
    doesNotMatch(renderToStaticMarkup(<Markdown text={text}/>), /<table/);
  }
});
