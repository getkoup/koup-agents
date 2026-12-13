import { test } from 'node:test';
import { deepStrictEqual as equal, ok } from 'node:assert/strict';
import { pickerPosition } from './PickerMenu';

test('both pickers fit the visible phone viewport, including a panned keyboard and short landscape', () => {
  for (const kind of ['agent', 'client'] as const) {
    for (const view of [
      { width: 375, height: 667, offsetLeft: 0, offsetTop: 0 },
      { width: 320, height: 228, offsetLeft: 0, offsetTop: 160 },
      { width: 568, height: 320, offsetLeft: 0, offsetTop: 0 },
      { width: 275, height: 186, offsetLeft: 28, offsetTop: 230 },
    ]) {
      for (const top of [80, 170, 280, 378, 610]) {
        const box = pickerPosition(kind, { left: 180, top, bottom: top + 32 }, view);
        const start = box.up ? box.top - box.maxHeight : box.top;
        ok(start >= view.offsetTop + 12);
        ok(start + box.maxHeight <= view.offsetTop + view.height - 12);
        ok(box.maxHeight >= 160);
        ok(box.left >= view.offsetLeft + 12);
        ok(box.left + box.width <= view.offsetLeft + view.width - 12);
      }
    }
  }
});

test('desktop menus stay by their chips, above a bottom composer and below a high one', () => {
  const view = { width: 1440, height: 900, offsetLeft: 0, offsetTop: 0 };
  equal(pickerPosition('agent', { left: 576, top: 824, bottom: 856 }, view),
    { left: 576, top: 818, up: true, maxHeight: 460, width: 360 });
  equal(pickerPosition('client', { left: 670, top: 200, bottom: 232 }, view),
    { left: 670, top: 238, up: false, maxHeight: 420, width: 320 });
});
