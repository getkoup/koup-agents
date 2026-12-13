import { test } from 'node:test';
import { deepStrictEqual as equal, doesNotMatch, match } from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnswerChart } from './AnswerChart';

function trend(values: (number | null)[]) {
  const points = values.map((value,id) => ({
    id, label:'Dec ' + (9 + id), value, display:value === null ? '—' : String(value),
  }));
  return renderToStaticMarkup(<AnswerChart mode="trend" title="Created" points={points} selectedId={null} onSelect={() => {}} />);
}

test('Dec 9–11 booking volumes fill down to zero and retain their actual counts', () => {
  const html = trend([13,26,20]);
  match(html,/data-zero="true" style="top:100%"/);
  match(html,/L100 100 H0 Z/);
  equal([...html.matchAll(/aria-label="(Dec \d+, \d+)"/g)].map(m=>m[1]),['Dec 9, 13','Dec 10, 26','Dec 11, 20']);
});

test('the fill closes at zero on either side of a gap without inventing a value', () => {
  const html = trend([-4,-2,null,2,4]);
  match(html,/data-zero="true" style="top:50%"/);
  match(html,/L25 50 H0 Z/);
  match(html,/L100 50 H75 Z/);
  match(html,/aria-label="Dec 11, No data"/);
  match(trend([-8,-4]),/data-zero="true" style="top:0%"/);
  match(trend([-8,-4]),/L100 0 H0 Z/);
  doesNotMatch(trend([0,0]),/NaN|Infinity/);
  match(trend([null,null]),/No values reported/);
});
