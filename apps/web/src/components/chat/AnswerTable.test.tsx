import { test } from 'node:test';
import { deepStrictEqual as equal, doesNotMatch, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../Markdown';
import { BriefTable, briefOrder } from '../briefs/BriefTable';
import { AnswerDetails, AnswerGrid, RowDetailsContext } from './AnswerTable';
import { exportCells, reportData, sortedRows } from './reportData';

test('text-only Markdown including one-column and streaming answers has a final details action', () => {
  for (const live of [true, false]) {
    const html = renderToStaticMarkup(<Markdown live={live} text={'| Name |\n| --- |\n| **Jane** |\n| Pat |'} />);
    match(html, /<th[^>]*>Details<\/th><\/tr><\/thead>/);
    match(html, /<strong>Jane<\/strong>.*?<\/td><td[^>]*><button[^>]+aria-haspopup="dialog"[^>]+aria-label="View row details for Jane">View.*?<\/button><\/td><\/tr>/);
    equal(html.match(/>View<svg/g)?.length, 2);
    equal(html.match(/aria-label="Sort by /g)?.length, 1);
    doesNotMatch(html, /aria-label="Report view"/);
    if (live) doesNotMatch(html, /Download CSV/);
  }
});

test('only exact count cells with a provider offer metric dialogs, preserving Markdown links and emphasis', () => {
  const text = [
    '| Client | Bookings | LEADS | Contacts | Cost per booking | Previous leads | Contact ID |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Alpha | **1,204** | 0 | **[3](/contacts)** | 80 | 2 | 0012 |',
    '| Beta | — | [2](/leads) | 7 | 40 | 1 | 0021 |',
    '| Gamma | Pending | — | n/a | 4 | 3 | 0033 |',
  ].join('\n');
  for (const live of [false, true]) {
    const html = renderToStaticMarkup(<RowDetailsContext.Provider value={() => null}>
      <Markdown live={live} text={text} />
    </RowDetailsContext.Provider>);
    equal(html.match(/aria-haspopup="dialog"/g)?.length, live ? 3 : 6);
    match(html, /<strong><a href="\/contacts"[^>]*>3<\/a><\/strong>/);
    match(html, /<a href="\/leads"[^>]*>2<\/a>/);
    if (!live) {
      match(html, /aria-label="1,204 Bookings for Alpha"><strong>1,204<\/strong><\/button>/);
      match(html, /aria-label="0 LEADS for Alpha">0<\/button>/);
      match(html, /aria-label="7 Contacts for Beta">7<\/button>/);
    }
  }
  const plain = renderToStaticMarkup(<Markdown text={text} />);
  equal(plain.match(/aria-haspopup="dialog"/g)?.length, 3);
});

test('rates, amounts, fractional counts and missing counts never become metric actions', () => {
  const html = renderToStaticMarkup(<RowDetailsContext.Provider value={() => null}>
    <Markdown text={'| Bookings | Leads | Contacts |\n| --- | --- | --- |\n| $5 | 20% | 1.5 |\n| $7 | 10% | — |'} />
  </RowDetailsContext.Provider>);
  equal(html.match(/aria-haspopup="dialog"/g)?.length, 2);
});

test('sorted and paged grids keep one total, independent of the chart selection, with no inline details', () => {
  const data = reportData(['#', 'Creative', 'Leads', 'Ad ID'], [
    ['1', 'Alpha', '4', '004'], ['2', 'Beta', '12', '001'], ['', 'Total', '16', ''],
  ]);
  const sort = { column: 2, descending: true };
  const order = sortedRows(data, sort);
  const header = data.headers.map(text => ({ text, content: text }));
  const rows = data.cells.map(row => row.map((text, i) => ({ text, content: i === 1 ? <a href="/ad">{text}</a> : text })));
  for (const page of [order, order.slice(0, 1), order.slice(1)]) {
    const html = renderToStaticMarkup(
      <RowDetailsContext.Provider value={() => { throw new Error('A closed dialog requested source records'); }}>
        <AnswerGrid {...{ data, header, rows, sort }} selected={1} order={page} changeSort={() => {}} />
      </RowDetailsContext.Provider>
    );
    equal([...html.matchAll(/aria-label="View row details for ([^"]+)"/g)].map(m => m[1]), [...page.map(i => data.labels[i]), 'Total']);
    match(html, /<tfoot><tr.*?aria-label="16 Leads for Total".*?row details for Total/);
    equal(html.match(/<tr[ >]/g)?.length, page.length + 2);
    doesNotMatch(html, /colspan|aria-expanded|Hide row details|<dl/i);
  }
  for (const row of [order[0], data.total!]) {
    for (const columnIndex of [undefined, 2]) {
      const calls: unknown[] = [];
      // Modal portals mount only on the client. Render their real content directly for SSR.
      const html = renderToStaticMarkup(
        <RowDetailsContext.Provider value={(headers, values, column) => {
          calls.push([headers, values, column]);
          return <button>Open source records</button>;
        }}>
          <AnswerDetails {...{ data, rows, row, columnIndex }} />
        </RowDetailsContext.Provider>
      );
      equal(calls, [[data.headers, data.cells[row], columnIndex]]);
      match(html, /<dt>#<\/dt>/);
      match(html, /<dt>Creative<\/dt><dd><a href="\/ad">/);
      match(html, /<button>Open source records<\/button><details[^>]*><summary[^>]*>Original row<\/summary>.*?<dt>Ad ID<\/dt><dd>(001|—)<\/dd>.*?<\/dl>.*?<\/details>/);
      if (columnIndex === undefined) doesNotMatch(html, /aria-current/);
      else {
        equal(html.match(/aria-current/g)?.length, 1);
        match(html, /aria-current="true"><dt>Leads<\/dt><dd>(12|16)<\/dd>/);
      }
    }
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
  equal(html.match(/aria-haspopup="dialog"/g)?.length, 2);
  doesNotMatch(html, /aria-expanded|colspan/i);
  match(html, /Show all 3/);
});

test('an unavailable metric leaves its row accessible and never requests records on render',()=>{
  function details():never { throw Error('No open dialog'); }
  details.canOpen=(headers:string[],_values:string[],column:number)=>headers[column]==='Leads';
  const html=renderToStaticMarkup(<RowDetailsContext.Provider value={details}>
    <Markdown text={'| Client | Bookings | Leads |\n| --- | --- | --- |\n| Sample | 8 | 9 |'}/>
  </RowDetailsContext.Provider>);
  doesNotMatch(html,/aria-label="8 Bookings/);
  match(html,/aria-label="9 Leads/);
  match(html,/View row details for Sample/);
});
