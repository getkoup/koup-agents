import { test } from 'node:test';
import { deepStrictEqual as equal, ok } from 'node:assert/strict';
import { exportCells, reportData, series, sortedRows } from './reportData';

const columns = ['Client', 'Dec 9', 'Dec 10', 'Dec 11', 'Total'];
const matrix = reportData(columns, [
  ['A', '12', '23', '20', '55'],
  ['B', '29', '10', '6', '45'],
  ['C', '0', '0', '0', '0'],
  ['Other', '35', '34', '25', '94'],
  ['All clients', '76', '67', '51', '194'],
]);

test('client breakdown plots actual daily totals and ranks clients without double counting the rollup', () => {
  equal(matrix.total, 4);
  equal(matrix.focus?.i, 4);
  ok(matrix.compare && matrix.trend);
  const daily = series(matrix, 'trend', 4, 4);
  equal(daily.map(p => [p.label, p.value]), [['Dec 9', 76], ['Dec 10', 67], ['Dec 11', 51]]);
  equal(series(matrix, 'trend', 4, 1).map(p => p.value), [29, 10, 6]);
  equal(series(matrix, 'bars', daily[1].id, 0).map(p => [p.label, p.value]), [['Other', 34], ['A', 23], ['B', 10], ['C', 0]]);
  equal(series(matrix, 'bars', 4, 0).map(p => p.value), [94, 55, 45, 0]);
  equal(sortedRows(matrix, null), [0, 1, 2, 3]);
});

test('values keep precision and missing values sort last in both directions', () => {
  const report = reportData(['Client', 'Spend', 'Change'], [
    ['A', '$9.50', '−8.5%'], ['C', '$1,222.00', '0%'], ['B', '—', '—'], ['D', '$0', '+11%'],
  ]);
  equal(sortedRows(report, { column: 1, descending: true }), [1, 0, 3, 2]);
  equal(sortedRows(report, { column: 1, descending: false }), [3, 0, 1, 2]);
  equal(sortedRows(report, { column: 0, descending: false }), [0, 2, 1, 3]);
  equal(series(report, 'bars', 2, 0).map(p => p.value), [11, 0, -8.5, null]);
  equal(series(report, 'bars', 1, 0)[0].display, '$1,222.00');
  equal(report.trend, false);
});

test('trend uses date rows in source order, preserving empty dates and excluding totals', () => {
  const report = reportData(['Date', 'Bookings'], [
    ['2026-12-09', '4'], ['2026-12-10', '—'], ['2026-12-11', '5'], ['Total', '9'],
  ]);
  ok(report.trend && !report.across);
  equal(series(report, 'trend', 1, 0).map(p => p.value), [4, null, 5]);
});

test('no misleading comparisons for numbers used as IDs, prose, mixed currencies or units', () => {
  const report = reportData(['Account', 'Ad ID', 'Budget', 'Status'],
    [['Alpha', '1122', '$7', 'On'], ['Beta', '3377', '€2', 'Off']]);
  equal(report.metrics, []);
  ok(!report.compare && !report.trend);
  const mixed = reportData(['Client', 'Mon', 'Tue'], [['A', '10%', '15'], ['B', '8%', '6']]);
  equal(mixed.trend, false);
  const mixedCell = reportData(['Client', 'Spend'], [['A', '3'], ['B', '2 and 4']]);
  equal(mixedCell.compare, false);
});

test('spreadsheet export preserves order, quotes cells, guards formulas and includes the total once', () => {
  const report = reportData(['Account', 'Count'], [['A, "B"', '6'], ['=1+2', '-2'], ['Total', '4']]);
  equal(exportCells(report, [1, 0], 'csv'), '"Account","Count"\r\n"\'=1+2","-2"\r\n"A, ""B""","6"\r\n"Total","4"');
  equal(exportCells(report, [0, 1], 'tsv'), 'Account\tCount\r\nA, "B"\t6\r\n\'=1+2\t-2\r\nTotal\t4');
});

test('date columns with no data leave a gap and mixed values never become a continuous line', () => {
  const header = ['Client', 'Mon', 'Tue', 'Wed'];
  const report = reportData(header, [['A', '20', '—', '30'], ['B', '25', '', '35']]);
  ok(report.trend);
  equal(series(report, 'trend', 1, 1).map(p => p.value), [25, null, 35]);
  equal(reportData(header, [['A', '20', 'preliminary', '30']]).trend, false);
  equal(reportData(header, [['A', '20', '22', '30'], ['A', '21', '22', '32']]).compare, false);
});

test('row numbers never replace bookings as the comparison measure', () => {
  for (const ordinal of ['No', 'No.', 'Rank', '#']) {
    const report = reportData([ordinal, 'Client', 'Bookings'], [['1', 'A', '12'], ['2', 'B', '29']]);
    equal(report.labels, ['A', 'B']);
    equal(report.metrics.map(c => c.name), ['Bookings']);
    equal(series(report, 'bars', report.focus.i, 0).map(p => [p.label, p.value]), [['B', 29], ['A', 12]]);
  }
});

test('campaign charts exclude the supplied spend rollup, while retaining the total in the table', () => {
  const data = reportData(['Campaign', 'Leads', 'Spend (USD)'], [
    ['Total Care', '5', '6,000.00'], ['B', '7', '9,000.00'], ['Total for campaigns with spend', '12', '15,000.00'],
  ]);
  equal(data.total, 2);
  equal(series(data, 'bars', 1, 0).map(point => point.label), ['B', 'Total Care']);
  ok(exportCells(data, data.body, 'tsv').includes('Total for campaigns with spend'));
});
