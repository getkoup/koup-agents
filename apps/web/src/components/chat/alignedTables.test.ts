import { test } from 'node:test';
import { strictEqual as equal } from 'node:assert/strict';
import { normalizeAlignedTables as normalize } from './alignedTables';

const clients = `Client                      Dec 9   Dec 10   Dec 11   Total
Mango Hand Car Wash            12       23       20      55
The Wash                       29       10        6      45
Tint Lab                        3        5        3      11
719 Auto Customs                0        0        0       0`;

const table = `| Client | Dec 9 | Dec 10 | Dec 11 | Total |
| --- | --- | --- | --- | --- |
| Mango Hand Car Wash | 12 | 23 | 20 | 55 |
| The Wash | 29 | 10 | 6 | 45 |
| Tint Lab | 3 | 5 | 3 | 11 |
| 719 Auto Customs | 0 | 0 | 0 | 0 |`;

test('keeps the reported summary after a blank without recomputing totals', () => {
  const report = clients + '\n\nAll clients                    76       67       51     194';
  const result = table + '\n| All clients | 76 | 67 | 51 | 194 |';
  equal(normalize(report), result);
  equal(normalize(result), result);
});

test('keeps the adjacent Total, counting note, surrounding Markdown and CRLF', () => {
  const intro = '### This week\n\n';
  const note = '\n\nCounting note: excludes [duplicates](/help).  \nSee `count`.\n';
  const crlf = (text: string) => text.replaceAll('\n', '\r\n');
  equal(normalize(crlf(intro + clients + '\nTotal                         76       67       51     194' + note)),
    crlf(intro + table + '\n| Total | 76 | 67 | 51 | 194 |' + note));
});

test('tab-separated reports keep literal values and separate adjacent prose from the GFM table', () => {
  const input = 'Results:\nShop\tSpend\tChange\nA & B\t$1,234.00\t-2.5%\nCafé 9\t€0.00\t+10%\nFigures are preliminary.';
  equal(normalize(input), 'Results:\n\n| Shop | Spend | Change |\n| --- | --- | --- |\n| A & B | $1,234.00 | -2.5% |\n| Café 9 | €0.00 | +10% |\n\nFigures are preliminary.');
});

test('does not pull in arbitrary rows from another paragraph or fenced code', () => {
  for (const suffix of ['\n\nOther  1  2  3  4', '\n\nTotal  1  2  3', '\n~~~\nTotal  1  2  3  4\n\n~~~']) {
    equal(normalize(clients + suffix), table + suffix);
  }
});

test('keeps fenced examples intact and resumes after a matching closing fence', () => {
  const code = '  ````text\n```\n\n' + clients + '\n~~~\n  `````\n';
  const more = '\n~~~txt\n' + clients + '\n~~~ trailing text\n\n' + clients;
  equal(normalize(code + clients + more), code + table + more);
});

test('rejects ambiguous prose, missing cells, mixed delimiters and ragged reports as a whole', () => {
  for (const input of [
    '', 'Nothing  to see  here.\nThis  is just  text.\nSo  is  this.',
    'Client Total Sales\nA 1 2\nB 3 4',
    'Words  Numbers\nA  1\nB  2',
    'Shop  Leads  Sales\nShop A  1  2',
    'Shop A  1  2\nShop B  3  4\nShop C  5  6',
    'Shop\tLeads\tSales\nA\t1\t2\nB\t\t4\nC\t3\t4',
    'Shop\tLeads\tSales\nA\t1\t2\nB\t3\t4\t',
    'Shop\tLeads\tSales\nA  5\t1\t2\nB\t3\t4',
    clients + '\nOther 1 2 3 4',
    clients + '\nOther  1  2  3', clients + '\nOther  1  2  3  4  5',
    clients + '\nOther  1  2  N/A  4', clients + '\nOther\t1\t2\t3\t4',
  ]) equal(normalize(input), input);
});

test('leaves Markdown, links, code, lists and potentially active content untouched', () => {
  for (const input of [
    '<pre>\n\n' + clients + '\n\n</pre>',
    table, '`' + clients + '`', '`example\n' + clients + '\nend`',
    ...['    ', '\t', '> ', '- ', '1. '].map(prefix => clients.replace(/^/gm, prefix)),
    '- Example\n' + clients, '[example\n' + clients + '\n](url)',
    ...['1. Shop', '[shop](https://example.com)', 'www.example.com', 'a@example.com',
      'https://example.com', '<img src=x>', 'A | B', '**Shop**', '`Shop`', 'A\\B']
      .map(label => clients.replace('The Wash', label)),
  ]) equal(normalize(input), input);
});

test('recovers independent reports while retaining other paragraphs verbatim', () => {
  const between = '\n\n[Source](https://example.com)\n\n- First\n- Second\n\n';
  equal(normalize(clients + between + clients), table + between + table);
});

test('recovers clear two-column comparisons and date headers', () => {
  equal(normalize('Client  Sales\nA  1\nB  2'), '| Client | Sales |\n| --- | --- |\n| A | 1 |\n| B | 2 |');
  equal(normalize('Client  2026-12-09  2026-12-10\nA  3  5\nB  0  1'),
    '| Client | 2026-12-09 | 2026-12-10 |\n| --- | --- | --- |\n| A | 3 | 5 |\n| B | 0 | 1 |');
});
