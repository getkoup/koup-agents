import { test } from 'node:test';
import { deepStrictEqual as equal } from 'node:assert/strict';
import { lineDiff } from './ReviewChange';

const side = (d: ReturnType<typeof lineDiff>, drop: 'add' | 'del') => d.filter((l) => l.kind !== drop).map((l) => l.text).join('\n');

test('marks only the changed line', () => {
  equal(lineDiff('a\nb\nc', 'a\nB\nc'), [{ kind: 'same', text: 'a' }, { kind: 'del', text: 'b' }, { kind: 'add', text: 'B' }, { kind: 'same', text: 'c' }]);
});
test('handles empty sides', () => {
  equal(lineDiff('', 'a'), [{ kind: 'add', text: 'a' }]);
  equal(lineDiff('a', ''), [{ kind: 'del', text: 'a' }]);
  equal(lineDiff('', ''), []);
});
test('never hides text, including past the size limit', () => {
  for (const n of [7, 900]) {
    const before = Array.from({ length: n }, (_, i) => `l${i % 5}`).join('\n'), after = Array.from({ length: n + 3 }, (_, i) => `l${i % 4}`).join('\n');
    const d = lineDiff(before, after);
    equal(side(d, 'add'), before);
    equal(side(d, 'del'), after);
  }
});
