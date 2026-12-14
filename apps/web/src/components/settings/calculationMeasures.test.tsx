import { deepStrictEqual, doesNotMatch, match, ok, strictEqual } from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CalculationRule } from '@koup-agents/contracts';
import { CalculationExample, CalculationFieldsEditor } from './CalculationFields';
import {
  asCalculationResult, buildRule, CURRENCIES, describeCalculation, EMPTY_FIELDS, fieldsFrom, formatValue, METRICS, PRESETS, syntheticExample, type RuleFields,
} from './calculationMeasures';

/* Ported from the deleted calculationRules.test.tsx. All values are synthetic. */
const CPB: CalculationRule = { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] };
const CPL: CalculationRule = { metric: 'cost_per_lead', sources: ['website', 'form'] };

test('all eight measures build canonical rules from shared sources, statuses and currencies', () => {
  strictEqual(METRICS.length, 8);
  for (const metric of METRICS) {
    const f: RuleFields = { metric, sources: ['form', 'website'], statuses: ['showed', 'confirmed'], currency: 'USD' };
    const built = buildRule(f);
    ok(built.ok, metric);
    if (built.ok) ok(syntheticExample(built.rule), metric);
  }
  deepStrictEqual(buildRule({ ...EMPTY_FIELDS, metric: 'cost_per_lead', sources: ['form', 'website'] }), { ok: true, rule: CPL });
  strictEqual(buildRule(EMPTY_FIELDS).ok, false);
  strictEqual(buildRule({ ...EMPTY_FIELDS, metric: 'cost_per_booking' }).ok, false);
  strictEqual(buildRule({ ...EMPTY_FIELDS, metric: 'collections', currency: 'XXX' }).ok, false);
  ok(CURRENCIES.includes('USD') && !CURRENCIES.includes('XXX') && !CURRENCIES.includes('XAU'));
  deepStrictEqual(fieldsFrom(CPL, fieldsFrom(CPB)).statuses, ['confirmed', 'showed'], 'switching measure keeps other ticks');
  deepStrictEqual(PRESETS.map(p => p.rule), [CPB, CPL]);
  match(describeCalculation(CPB), /booking/i);
});

test('worked synthetic examples show units and no value instead of zero', () => {
  strictEqual(formatValue(syntheticExample(CPB)!), '30.00 USD per booking');
  strictEqual(formatValue(syntheticExample(CPL)!), '20.00 USD per lead');
  strictEqual(formatValue(syntheticExample({ metric: 'booking_roas', statuses: ['confirmed', 'showed'] })!), '2.50×');
  strictEqual(formatValue(syntheticExample({ metric: 'collections', currency: 'JPY' })!), '75 JPY');
  strictEqual(syntheticExample({ metric: 'nonsense' }), null);
  const html = renderToStaticMarkup(<CalculationExample title="Worked example" note="Synthetic" result={syntheticExample(CPB)} />);
  match(html, /30\.00 USD per booking/); match(html, /Synthetic/);
  const none = renderToStaticMarkup(<CalculationExample title="x" result={{ ...syntheticExample(CPB)!, status: 'zero_denominator', value: null }} />);
  doesNotMatch(none, />0(\.00)? USD/);
  const fields = renderToStaticMarkup(<CalculationFieldsEditor fields={fieldsFrom(CPB)} onChange={() => {}} />);
  strictEqual(fields.match(/<option value="[a-z_]+"/g)?.length, 8);
  match(fields, /Exact Meta match only\. Unmatched bookings are excluded/);
});

test('server previews are accepted only when they look like a calculation result', () => {
  const r = syntheticExample(CPB)!;
  deepStrictEqual(asCalculationResult(r), r);
  strictEqual(asCalculationResult({ value: 1 }), null);
  strictEqual(asCalculationResult(null), null);
});
