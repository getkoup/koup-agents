'use client';
import { useId } from 'react';
import type { CalculationResult } from '@koup-agents/contracts';
import { Button, Checkbox, Select, Tag } from '../ui';
import {
  BOOKING_STATUSES, buildRule, CALCULATION_LABELS, CALCULATION_SOURCES, CURRENCIES, fieldsFrom, formatValue, INPUT_LABEL, METRIC_HELP, metricKind, METRICS,
  PRESETS, SOURCE_LABEL, STATUS_LABEL, STATUS_TEXT, type RuleFields,
} from './calculationMeasures';

/** Ported from the retired CalculationRulesEditor (RuleFieldsEditor). */
export function CalculationFieldsEditor({ fields, disabled, onChange }: { fields: RuleFields; disabled?: boolean; onChange: (f: RuleFields) => void }) {
  const id = useId();
  const kind = fields.metric ? metricKind(fields.metric) : null;
  const help = fields.metric ? METRIC_HELP[fields.metric] : null;
  const built = buildRule(fields);
  const toggle = <T extends string>(list: T[], v: T, on: boolean, order: readonly T[]) => order.filter(x => x === v ? on : list.includes(x));
  return (
    <fieldset disabled={disabled} className="flex min-w-0 flex-col gap-3.5 rounded-xl border border-line p-3.5">
      <legend className="px-1 text-[13px] font-medium">Measure</legend>
      <div className="flex min-w-0 flex-col gap-1.5">
        <label htmlFor={id} className="text-[12.5px] text-muted">Fixed measure</label>
        <Select id={id} value={fields.metric} aria-describedby={help ? id + '-help' : undefined}
          onChange={e => onChange({ ...fields, metric: e.target.value as RuleFields['metric'] })}>
          <option value="" disabled>Choose one of {METRICS.length} measures</option>
          {METRICS.map(m => <option key={m} value={m}>{CALCULATION_LABELS[m]}</option>)}
        </Select>
        {help && (
          <div id={id + '-help'} className="text-[12.5px] leading-snug text-muted">
            <p>{help.about}</p>
            <p><span className="font-medium text-fg">Unit</span> · {help.unit}. <span className="font-medium text-fg">Attribution</span> · {help.attribution}</p>
          </div>
        )}
      </div>
      {kind === 'sources' && (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-[12.5px] text-muted">Lead sources to include</legend>
          {CALCULATION_SOURCES.map(src => <Checkbox key={src} label={SOURCE_LABEL[src]} disabled={disabled} checked={fields.sources.includes(src)}
            onChange={on => onChange({ ...fields, sources: toggle(fields.sources, src, on, CALCULATION_SOURCES) })} />)}
        </fieldset>
      )}
      {kind === 'statuses' && (
        <fieldset className="flex min-w-0 flex-col gap-2">
          <legend className="mb-1 text-[12.5px] text-muted">Booking statuses to include · deleted bookings never count</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {BOOKING_STATUSES.map(st => <Checkbox key={st} label={STATUS_LABEL[st]} disabled={disabled} checked={fields.statuses.includes(st)}
              onChange={on => onChange({ ...fields, statuses: toggle(fields.statuses, st, on, BOOKING_STATUSES) })} />)}
          </div>
        </fieldset>
      )}
      {kind === 'currency' && (
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor={id + '-cur'} className="text-[12.5px] text-muted">Square currency</label>
          <Select id={id + '-cur'} value={fields.currency} onChange={e => onChange({ ...fields, currency: e.target.value })}>
            <option value="" disabled>Choose one currency</option>
            {CURRENCIES.map(c => <option key={c} value={c}>{c}</option>)}
          </Select>
        </div>
      )}
      {!built.ok && fields.metric && <p className="text-[12.5px] text-warn" role="status">{built.reason}</p>}
    </fieldset>
  );
}

export function CalculationPresets({ disabled, onPick }: { disabled?: boolean; onPick: (fields: RuleFields, name: string) => void }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Start from a preset">
      <span className="text-[12.5px] text-muted">Start from</span>
      {PRESETS.map(p => <Button key={p.id} size="sm" variant="ghost" disabled={disabled} onClick={() => onPick(fieldsFrom(p.rule), p.name)}>{p.label}</Button>)}
    </div>
  );
}

/** One worked example. Ported from the retired editor's ExampleView. */
export function CalculationExample({ title, result, note }: { title: string; result: CalculationResult | null; note?: string }) {
  return (
    <div className="min-w-0 flex-1 rounded-lg border border-line bg-surface p-3">
      <p className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[12px] font-medium text-muted"><span>{title}</span>{note && <Tag>{note}</Tag>}</p>
      {!result ? <p className="text-[13px] text-muted">Choose a measure to see a worked example.</p> : (
        <dl className="flex flex-col gap-1 text-[12.5px] leading-snug">
          <div><dt className="sr-only">Result</dt><dd className="text-[15px] font-medium tabular">{formatValue(result)}</dd></div>
          {result.status !== 'ready' && <div><dt className="sr-only">Status</dt><dd className="text-warn">{STATUS_TEXT[result.status]}</dd></div>}
          <div><dt className="inline font-medium">Formula</dt> <dd className="inline text-muted [overflow-wrap:anywhere]">{result.formula}</dd></div>
          <div><dt className="inline font-medium">Unit</dt> <dd className="inline text-muted">{result.unit}</dd></div>
          <div><dt className="inline font-medium">Clock</dt> <dd className="inline text-muted">{result.clock}</dd></div>
          {Object.keys(result.inputs).length > 0 && <div><dt className="font-medium">Worked inputs</dt><dd>
            <ul className="text-muted">{Object.entries(result.inputs).map(([k, v]) => <li key={k} className="tabular">{INPUT_LABEL[k] ?? k}: {String(v)}</li>)}</ul>
          </dd></div>}
          {result.exclusions.length > 0 && <div><dt className="font-medium">Excluded</dt><dd>
            <ul className="list-disc pl-4 text-muted">{result.exclusions.map((x, i) => <li key={i} className="[overflow-wrap:anywhere]">{x}</li>)}</ul>
          </dd></div>}
        </dl>
      )}
    </div>
  );
}
