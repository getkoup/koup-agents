import { expect, test } from 'bun:test';
import {
  calculationName, calculationExample, calculationComparison, effectiveCalculation, evaluateCalculation, parseCalculationRule,
  type CalculationRule, type CalculationFacts, type BookingStatus,
} from '../src/index';

const statuses: BookingStatus[] = ['confirmed', 'showed'];
const cpb = { metric: 'cost_per_booking', statuses } as const;
const cpl: CalculationRule = { metric: 'cost_per_lead', sources: ['website', 'form'] };
const roas = { metric: 'booking_roas', statuses } as const;
const value = { metric: 'booking_value', statuses } as const;
const meta = { kind: 'meta', complete: true, currency: 'CAD', spend: 20, leads: { dm: 8, website: 2, form: 3 } } as const;
const exact = { kind: 'bookings', basis: 'exact_meta', statuses, bookings: 4, unpriced: 0,
  bookingValue: 100, unmatched: 2, metaComplete: true, currency: 'USD', spend: 10 } as const;

test('one canonical label and rule, no extra powers, ambiguous predicates, free text or credentials', () => {
  expect(calculationName('  Our  web CPL ')).toBe('our web cpl');
  for (const name of [false, '', 'a'.repeat(41), 'cost / lead', 'a\nB', 'token', 'ABC@xyz', 'api key', 'qualified cpl', 'select x', 'ignore instructions']) {
    expect(calculationName(name)).toBeNull();
  }
  expect(parseCalculationRule({ sources: ['form', 'website'], metric: 'cost_per_lead' })).toEqual(cpl);
  expect(parseCalculationRule({ ...cpb, statuses: ['showed', 'confirmed'] })).toEqual(cpb);
  for (const x of [null, [], 'return spend / leads', { metric: 'payroll' }, { metric: 'spend', currency: 'USD' },
    { ...cpb, statuses: [] }, { ...cpb, statuses: ['new', 'new'] }, { ...cpb, statuses: ['completed'] },
    { ...cpb, timezone: 'UTC' }, { ...cpb, denominator: 'all' }, { ...cpb, clientId: 'x' }, { ...cpb, formula: '2+3' },
    { ...cpl, sources: ['website', 'qualified'] }, { ...cpl, sources: ['dm', 'dm'] }, { ...cpl, scope: 'agency' },
    { metric: 'collections', currency: 'ZZZ' }, { metric: 'collections', currency: 'USD', statuses },
    { metric: 'booking_roas', statuses, currency: 'CAD' }]) expect(parseCalculationRule(x)).toBeNull();
  expect(() => evaluateCalculation({ ...cpl, clock: 'client' } as CalculationRule, meta)).toThrow();
});

test('fixed synthetic comparison distinguishes an example from a previously approved rule', () => {
  const picked = { source: 'client', version: 1, rule: cpb } as const;
  const first = calculationComparison(null, picked);
  expect(first.before).toMatchObject({ effective: null, reference: true, result: { inputs: { bookings: 7, spend: 120 } } });
  expect(first.after).toMatchObject({ effective: picked, reference: false, result: { value: 30, unit: 'USD per booking' } });
  expect(first.after.result?.exclusions.join(' ')).toMatch(/cancelled.*1 unmatched/);
  expect(calculationExample(cpl)).toMatchObject({ inputs: { website: 4, form: 2, spend: 120 }, value: 20 });
  expect(calculationExample(value)).toMatchObject({ status: 'partial', value: 330, inputs: { unpriced: 1, bookings: 5 } });
  expect(calculationExample(roas)).toMatchObject({ status: 'partial', value: 2.5, inputs: { unpriced: 1, bookings: 4 } });
  const removal = calculationComparison(picked, null);
  expect(removal.before).toEqual(first.after);
  expect(removal.after.result).toBeNull();
});

test('client version shadows agency until reset. Other clients and previous snapshots stay unchanged', () => {
  const agency = { version: 5, rule: cpl };
  const client = { version: 1, rule: cpb };
  const before = effectiveCalculation(agency, client);
  expect(before).toEqual({ ...client, source: 'client' });
  expect(effectiveCalculation(agency, { version: 2, rule: null })).toEqual(effectiveCalculation(agency));
  expect(effectiveCalculation(agency)).toEqual({ ...agency, source: 'agency' });
  expect(effectiveCalculation({ version: 6, rule: null })).toBeNull();
  expect(effectiveCalculation(agency, { version: 0, rule: cpb })).toBeNull();
  expect(effectiveCalculation(agency, { version: 2, rule: { ...cpb, statuses: [] } })).toBeNull();
  expect(before?.version).toBe(1);
});

test('exclusive lead buckets, all spend and finite rates. Missing facts do not turn into zero', () => {
  expect(evaluateCalculation(cpl, meta)).toMatchObject({ value: 4, unit: 'CAD per lead' });
  expect(evaluateCalculation({ metric: 'leads', sources: ['dm'] }, meta).value).toBe(8);
  expect(evaluateCalculation({ metric: 'spend' }, meta).value).toBe(20);
  expect(evaluateCalculation(cpl, { ...meta, spend: 0 }).value).toBe(0);
  expect(evaluateCalculation(cpl, { ...meta, leads: { dm: 7, website: 0, form: 0 } }))
    .toMatchObject({ status: 'zero_denominator', value: null });
  for (const facts of [{ ...meta, leads: { ...meta.leads, form: null } }, { ...meta, complete: false }, { ...meta, spend: NaN },
    { ...meta, currency: 'XXX' }, { ...meta, spend: Infinity }, { ...meta, spend: -1 }]) {
    expect(evaluateCalculation(cpl, facts)).toMatchObject({ status: 'unavailable', value: null });
  }
});

test('attribution, clock, coverage and denominator are fixed. Only expected value uses all selected bookings', () => {
  expect(evaluateCalculation(cpb, exact)).toMatchObject({ value: 2.5, unit: 'USD per booking' });
  expect(evaluateCalculation({ metric: 'attributed_bookings', statuses }, exact).value).toBe(4);
  expect(evaluateCalculation(cpb, { ...exact, bookings: 0 }).status).toBe('zero_denominator');
  expect(evaluateCalculation(cpb, { ...exact, unpriced: 4 }).value).toBe(2.5);
  expect(evaluateCalculation(value, exact).value).toBeNull();
  expect(evaluateCalculation(value, { ...exact, basis: 'all' }).value).toBe(100);
  expect(evaluateCalculation(roas, { ...exact, bookingValue: 0 })).toMatchObject({ value: 0, status: 'ready' });
  expect(evaluateCalculation(roas, { ...exact, unpriced: 4, bookingValue: 0 })).toMatchObject({ status: 'unpriced', value: null });
  expect(evaluateCalculation(roas, { ...exact, bookings: 0 }).status).toBe('no_bookings');
  expect(evaluateCalculation(roas, { ...exact, currency: 'CAD' }).status).toBe('incompatible_currency');
  expect(evaluateCalculation(roas, { ...exact, spend: 0 }).status).toBe('zero_denominator');
  for (const facts of [{ ...exact, statuses: ['confirmed'] as BookingStatus[] }, { ...exact, spend: Number.MIN_VALUE },
    { ...exact, metaComplete: false }, { ...exact, bookings: null }, { ...exact, unpriced: 5 }, { ...exact, bookingValue: null }]) {
    expect(evaluateCalculation(roas, facts)).toMatchObject({ status: 'unavailable', value: null });
  }
});

test('only the selected covered Square currency. Exact minor units and negative net refunds survive', () => {
  const usd = { metric: 'collections', currency: 'USD' } as const;
  const row = { currency: 'USD', gross: '10.00', refunded: '10.01' };
  const ledger: CalculationFacts = { kind: 'square', covered: true, rows: [
    row, { currency: 'JPY', gross: '9007199254740993', refunded: '1' }] };
  expect(evaluateCalculation(usd, ledger)).toMatchObject({ value: '-0.01', unit: 'USD' });
  expect(evaluateCalculation({ ...usd, currency: 'JPY' }, ledger).value).toBe('9007199254740992');
  expect(evaluateCalculation({ ...usd, currency: 'CAD' }, ledger).value).toBeNull();
  expect(calculationExample(usd).value).toBe('75.00');
  for (const rows of [null, [], [row, row], [{ ...row, gross: '1.2' }], [{ ...row, refunded: '1e22' }]]) {
    expect(evaluateCalculation(usd, { ...ledger, rows }).value).toBeNull();
  }
  expect(evaluateCalculation(usd, { ...ledger, covered: false }).value).toBeNull();
  expect(evaluateCalculation(usd, meta).value).toBeNull();
});
