import { expect, test } from 'bun:test';
import { resultGaps, withGaps } from '../src/gaps';

// gaps[] restates coverage the reports already compute (W5). Figures and key
// order are unchanged; complete results get no gaps key at all.
test('complete results are returned untouched', () => {
  const complete = { total: 3, pricing: { status: 'complete' }, sources: { metaComplete: true, ghlComplete: true }, basis: 'b' };
  expect(withGaps(complete, 'booking_breakdown')).toBe(complete);
  expect(withGaps({ status: 'ready', value: 1 }, 'calculation')).toEqual({ status: 'ready', value: 1 });
  expect(withGaps({ status: 'covered' }, 'square_payments')).toEqual({ status: 'covered' });
});

test('pricing, connection, square, coverage, section and calculation gaps', () => {
  expect(resultGaps({ pricing: { status: 'partial', dm: { status: 'unpriced' }, unmatched: { status: 'unavailable' } } })).toEqual([
    { code: 'PARTIAL', field: 'pricing', message: expect.stringContaining('priced subtotal') },
    { code: 'PARTIAL', field: 'pricing.dm', message: expect.stringContaining('not $0') },
    { code: 'NO_COVERAGE', field: 'pricing.unmatched', message: expect.any(String) },
  ]);
  expect(resultGaps({ sources: { metaComplete: false, ghlComplete: false } }).map(g => [g.code, g.field]))
    .toEqual([['NOT_CONNECTED', 'sources.metaComplete'], ['NOT_CONNECTED', 'sources.ghlComplete']]);
  expect(resultGaps({ status: 'unassigned', warning: 'No production Square location is assigned to this client.' }, 'square_payments'))
    .toEqual([{ code: 'NOT_CONNECTED', message: 'No production Square location is assigned to this client.' }]);
  expect(resultGaps({ coverage: { ghlComplete: true, square: { status: 'partial', warning: 'Partial.' } } }))
    .toEqual([{ code: 'PARTIAL', field: 'coverage.square', message: 'Partial.' }]);
  expect(resultGaps({ bookings: { actual: 4, coverage: 'partial' } })[0]).toMatchObject({ code: 'PARTIAL', field: 'bookings' });
  expect(resultGaps({ bookings: { available: false, reason: 'No GHL.' }, meta: { available: true } }))
    .toEqual([{ code: 'NOT_CONNECTED', field: 'bookings', message: 'No GHL.' }]);
  expect(resultGaps({ status: 'unpriced' }, 'calculation')).toEqual([{ code: 'PARTIAL', field: 'value', message: expect.any(String) }]);
  // A top-level status means something else outside these two reports.
  expect(resultGaps({ status: 'partial' }, 'client_summary')).toEqual([]);
});

test('gaps sits before the pinned trailing keys', () => {
  const out = withGaps({ total: 3, missing: 1, pricing: { status: 'partial' }, basis: 'b', definitions: {} }, 'booking_breakdown');
  expect(Object.keys(out)).toEqual(['total', 'missing', 'gaps', 'pricing', 'basis', 'definitions']);
  expect(Object.keys(withGaps({ a: 1, sources: { ghlComplete: false } }))).toEqual(['a', 'sources', 'gaps']);
});
