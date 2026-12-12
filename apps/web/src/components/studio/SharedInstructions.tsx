'use client';
import { useRef } from 'react';
import { Icon } from '../icons';
import { Button, Disclosure, Field, Textarea } from '../ui';
import { appendRule, MAX_INSTRUCTIONS } from './instructions';

const RULES = [
  'State the date range and comparison period for every report.',
  'Flag missing data and explain how it affects the conclusion.',
  'Ask which client to use if the request is ambiguous.',
];

export function SharedInstructions({ value, onChange, creating = false }: {
  value: string; onChange: (text: string) => void; creating?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  function insert(next: string) {
    onChange(next);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(next.length, next.length);
    });
  }
  return (
    <div>
      <Field label={creating ? 'Shared instructions (optional)' : 'Shared instructions'}
        hint={<span className="tabular">{value.length.toLocaleString()} of {MAX_INSTRUCTIONS.toLocaleString()} characters</span>}>
        {(id) => <Textarea id={id} ref={input} rows={creating ? 5 : 10} maxLength={MAX_INSTRUCTIONS} value={value}
          onChange={(e) => onChange(e.target.value)} placeholder="Describe how to work, what to check and when to ask for help." />}
      </Field>
      <Disclosure className="mt-3" label="Add a sample rule" defaultOpen={!creating && !value}>
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface px-3">
          {RULES.map((rule) => {
            const next = appendRule(value, rule);
            return (
              <li key={rule} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
                <span>{rule}</span>
                {next === null ? <span className="shrink-0 text-xs text-muted">{value.includes(rule) ? 'Added' : 'Too long'}</span>
                  : <Button size="sm" aria-label={`Add rule: ${rule}`} onClick={() => insert(next)}><Icon name="plus" size={13} />Add</Button>}
              </li>
            );
          })}
        </ul>
      </Disclosure>
    </div>
  );
}
