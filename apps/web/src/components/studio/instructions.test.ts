import { strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { appendRule, MAX_INSTRUCTIONS, withCorrection } from './instructions';

test('sample rules are editable lines that preserve the draft and avoid duplicate lines', () => {
  strictEqual(appendRule('', 'Check dates.'), 'Check dates.');
  strictEqual(appendRule('Intro.\n', 'Check dates.'), 'Intro.\nCheck dates.');
  strictEqual(appendRule('Intro.  ', 'Check dates.'), 'Intro.  \nCheck dates.');
  strictEqual(appendRule('Intro.\n Check dates. \nDone.', 'Check dates.'), null);
});

test('the instructions cap includes the separator and never truncates existing text', () => {
  const text = 'x'.repeat(MAX_INSTRUCTIONS - 2);
  strictEqual(appendRule(text, 'a'), text + '\na');
  strictEqual(appendRule(text, 'ab'), null);
});

test('corrections stay editable without repeating saved multi-line preferences or truncating drafts', () => {
  const current = 'First line\n  State the dates. \nShow sources.\nLast line';
  strictEqual(withCorrection(current, 'State the dates.\nShow sources.'), current);
  strictEqual(appendRule(current, 'State the dates.\nShow sources.'), null);
  strictEqual(withCorrection(current, 'Show sources.\nAdd a summary.'), current + '\nShow sources.\nAdd a summary.');
  const full = 'x'.repeat(4000);
  strictEqual(withCorrection(full, '  Include totals.  '), full + '\nInclude totals.');
});
