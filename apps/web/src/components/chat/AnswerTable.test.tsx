import { test } from 'node:test';
import { deepStrictEqual as equal, doesNotMatch, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../Markdown';
import { BriefTable, briefOrder } from '../briefs/BriefTable';
import { AnswerGrid, RowDetailsContext } from './AnswerTable';
import { exportCells, reportData, sortedRows } from './reportData';

test('text-only Markdown including one-column and streaming answers has a final details action', () => {
  for (const live of [true, false]) {
    const html = renderToStaticMarkup(<Markdown live={live} text={'| Name |\n| --- |\n| **Jane** |\n| Pat |'} />);
    match(html, /<th[^>]*>Details<\/th><\/tr><\/thead>/);
    match(html, /<strong>Jane<\/strong>.*?<\/td><td[^>]*><button[^>]+aria-expanded="false"[^>]+aria-label="View row details for Jane">View.*?<\/button><\/td><\/tr>/);
    equal(html.match(/>View<svg/g)?.length, 2);
    equal(html.match(/aria-label="Sort by /g)?.length, 1);
    doesNotMatch(html, /aria-label="Report view"/);
    if (live) doesNotMatch(html, /Download CSV/);
  }
});

test('sorted rows and totals pass only the selected source cells to supplemental details', () => {
  const data = reportData(['#', 'Creative', 'Leads', 'Ad ID'], [
    ['1', 'Alpha', '4', '004'], ['2', 'Beta', '12', '001'], ['', 'Total', '16', ''],
  ]);
  const sort = { column: 2, descending: true };
  const order = sortedRows(data, sort);
  const header = data.headers.map(text => ({ text, content: text }));
  const rows = data.cells.map(row => row.map((text, i) => ({ text, content: i === 1 ? <a href="/ad">{text}</a> : text })));
  for (const selected of [null, 1, 2]) {
    const calls: string[][][] = [];
    const html = renderToStaticMarkup(
      <RowDetailsContext.Provider value={(headers, values) => {
        calls.push([headers, values]);
        return <button>Open source records</button>;
      }}>
        <AnswerGrid {...{ data, header, rows, selected, order, sort }} changeSort={() => {}} toggleRow={() => {}} />
      </RowDetailsContext.Provider>
    );
    equal(calls, selected === null ? [] : [[data.headers, data.cells[selected]]]);
    match(html, /<tfoot><tr.*?row details for Total/);
    if (selected === null) continue;
    const id = html.match(/aria-controls="([^"]+)"/)?.[1];
    equal(!!id && html.includes('id="' + id + '"'), true);
    match(html, /colSpan="5"/i);
    match(html, /<dt>#<\/dt>/);
    match(html, /<dt>Creative<\/dt><dd><a href="\/ad">/);
    match(html, /<dt>Ad ID<\/dt><dd>(001|—)<\/dd>.*?<\/dl><button>Open source records/);
    equal(html.match(/>Row details</g)?.length, 1);
    equal(html.slice(html.indexOf('<tfoot>')).includes('Open source records'), selected === 2);
  }
  equal(exportCells(data, order, 'tsv'), '#\tCreative\tLeads\tAd ID\r\n2\tBeta\t12\t001\r\n1\tAlpha\t4\t004\r\n\tTotal\t16\t');
});

test('Brief sorting uses raw values and keeps unreported waits last, before limiting visible rows', () => {
  const rows = [{ minutes: 60 }, { minutes: null }, { minutes: 2400 }];
  const columns = [{ name: 'First reply', numeric: true, value: (r: typeof rows[number]) => r.minutes }];
  equal(briefOrder(rows, columns, { column: 0, descending: true }), [2, 0, 1]);
  equal(briefOrder(rows, columns, { column: 0, descending: false }), [0, 2, 1]);
  equal(briefOrder(rows, columns, null), [0, 1, 2]);
  const html = renderToStaticMarkup(<BriefTable label="Reply times" columns={columns} rows={rows} limit={2} />);
  equal(html.match(/>View<svg/g)?.length, 2);
  match(html, /Show all 3/);
});
