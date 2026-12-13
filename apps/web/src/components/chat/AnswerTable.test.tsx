import { test } from 'node:test';
import { deepStrictEqual as equal, doesNotMatch, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../Markdown';
import { BriefTable, briefOrder } from '../briefs/BriefTable';
import { AnswerDetails, AnswerGrid, chartChoice, RowDetailsContext } from './AnswerTable';
import { exportCells, reportData, sortedRows } from './reportData';

test('normal chat and live Markdown show readable, selectable tables without report actions', () => {
  for (const live of [true, false]) {
    for (const text of ['| Name |\n| --- |\n| **Jane** |\n| Pat |',
      '### Read me\n\nName | Status\n:--- | ---:\n**Jane** | \u0060ready\u0060\nPat | [Details](/self)',
      'Name | Leads\n--- | ---\n**Jane** | 12\nPat | 8\nTotal | 20']) {
      const html = renderToStaticMarkup(<RowDetailsContext.Provider value={() => null}>
        <Markdown artifact="inline" live={live} text={text} />
      </RowDetailsContext.Provider>);
      match(html, /<th scope="col".*?>Name<\/th>/);
      match(html, /<strong>Jane<\/strong>/);
      doesNotMatch(html, /<button|aria-haspopup|aria-sort|Report view|Download CSV/);
      if (text.includes('Status')) match(html, /text-align:right.*?<code>ready<\/code>.*?href="\/self"/);
      if (text.includes('Total')) match(html, /data-number="true" style="text-align:right">12.*?data-total="true"/);
    }
  }
});

test('chartable Markdown is interactive in an artifact without inventing records or graphing code', () => {
  const table = 'Campaign | Leads\n--- | ---:\nFirst | 9\nSecond | 12';
  const html = renderToStaticMarkup(<Markdown artifact="panel" text={'# Read me\n\n' + table + '\n\n~~~md\n' + table + '\n~~~'} />);
  equal(html.match(/aria-label="Report view"/g)?.length, 1);
  match(html, /Compare/);
  doesNotMatch(html, /aria-haspopup="dialog"|>Details<|>View</);
  const plain = renderToStaticMarkup(<Markdown artifact="panel" text={'A | B\n--- | ---\nOne | Two'} />);
  match(plain, /<table/);
  doesNotMatch(plain, /<button/);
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
      <Markdown artifact="panel" live={live} text={text} />
    </RowDetailsContext.Provider>);
    equal(html.match(/aria-haspopup="dialog"/g)?.length ?? 0, live ? 0 : 6);
    match(html, /<strong><a href="\/contacts"[^>]*>3<\/a><\/strong>/);
    match(html, /<a href="\/leads"[^>]*>2<\/a>/);
    if (!live) {
      match(html, /aria-label="1,204 Bookings for Alpha"><strong>1,204<\/strong><\/button>/);
      match(html, /aria-label="0 LEADS for Alpha">0<\/button>/);
      match(html, /aria-label="7 Contacts for Beta">7<\/button>/);
    }
  }
  const plain = renderToStaticMarkup(<Markdown text={text} />);
  doesNotMatch(plain, /aria-haspopup="dialog"/);
});

test('rates, amounts, fractional counts and missing counts never become metric actions', () => {
  const html = renderToStaticMarkup(<RowDetailsContext.Provider value={() => null}>
    <Markdown artifact="panel" text={'| Bookings | Leads | Contacts |\n| --- | --- | --- |\n| $5 | 20% | 1.5 |\n| $7 | 10% | — |'} />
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
  doesNotMatch(html, /aria-haspopup="dialog"|>View<|>Details</);
  const more = renderToStaticMarkup(<BriefTable label="Reply times" columns={columns} rows={rows}
    extra={row => row.minutes === 60 ? [{name: 'Context', value: 'After hours'}] : []} />);
  equal(more.match(/aria-haspopup="dialog"/g)?.length, 1);
  doesNotMatch(html, /aria-expanded|colspan/i);
  match(html, /Show all 3/);
});

test('a linked metric without a row target has no redundant View button',()=>{
  function details():never { throw Error('No open dialog'); }
  details.canOpen=(headers:string[],_values:string[],column?:number)=>column!==undefined && headers[column]==='Leads';
  const html=renderToStaticMarkup(<RowDetailsContext.Provider value={details}>
    <Markdown artifact="panel" text={'| Client | Bookings | Leads |\n| --- | --- | --- |\n| Sample | 8 | 9 |'}/>
  </RowDetailsContext.Provider>);
  doesNotMatch(html,/aria-label="8 Bookings/);
  match(html,/aria-label="9 Leads/);
  doesNotMatch(html,/View row details for Sample|>Details</);
});

test('mixed evidence shows View on matching rows only and requests no records until opened', () => {
  function details(): never { throw Error('No open dialog'); }
  details.canOpen = (_headers: string[], row: string[]) => row[0] === 'Beta';
  const html = renderToStaticMarkup(<RowDetailsContext.Provider value={details}>
    <Markdown artifact="panel" text={'Client | Bookings\n--- | ---\nAlpha | 4\nBeta | 8\nTotal | 12'} />
  </RowDetailsContext.Provider>);
  equal([...html.matchAll(/aria-label="View row details for ([^"]+)"/g)].map(m => m[1]), ['Beta']);
  equal(html.match(/aria-haspopup="dialog"/g)?.length, 2);
});

test('two chartable tables share one chart and never override an explicit table choice', () => {
  const first = chartChoice(undefined, { id: 'campaigns', view: 'bars', initial: true });
  const second = chartChoice(first, { id: 'days', view: 'trend', initial: true });
  equal(second, { id: 'campaigns', view: 'bars' });
  equal(chartChoice(second, { id: 'days', view: 'table' }), first);
  const switched = chartChoice(second, { id: 'days', view: 'trend' });
  equal(switched, { id: 'days', view: 'trend' });
  equal(chartChoice(switched, { id: 'campaigns', view: 'table' }), switched);
  const table = chartChoice(switched, { id: 'days', view: 'table' });
  equal(table, null);
  equal(chartChoice(table, { id: 'campaigns', view: 'bars', initial: true }), null);
});
