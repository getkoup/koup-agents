'use client';
import { useState, type ReactNode } from 'react';
import { RowFields, RowGrid } from '../chat/AnswerTable';
import type { Sort } from '../chat/reportData';
import { Button } from '../ui';

export type BriefColumn<T> = {
  name: string;
  value: (row: T) => string | number | null;
  numeric?: boolean;
  show?: (row: T) => string;
  cell?: (row: T) => ReactNode;
};

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

// Sort on the saved values, before formatting money, local times or durations.
export function briefOrder<T>(rows: T[], columns: BriefColumn<T>[], sort: Sort | null) {
  const order = rows.map((_, i) => i);
  if (!sort) return order;
  const { value } = columns[sort.column];
  return order.sort((a, b) => {
    const left = value(rows[a]), right = value(rows[b]);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    const diff = typeof left === 'number' && typeof right === 'number' ? left - right : natural.compare(String(left), String(right));
    return sort.descending ? -diff : diff;
  });
}

export function BriefTable<T>({ label, rows, columns, limit, extra, breakdown }: {
  label: string; rows: T[]; columns: BriefColumn<T>[]; limit?: number;
  extra?: (row: T) => { name: string; value: string }[];
  breakdown?: (row: T) => ReactNode;
}) {
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [all, setAll] = useState(false);
  const order = briefOrder(rows, columns, sort);
  const display = (column: BriefColumn<T>, row: T) => column.show?.(row) ?? String(column.value(row) ?? '—');
  return (
    <div className="@container tabular mt-2 min-w-0 text-[13px] [overflow-wrap:anywhere]">
      <RowGrid label={label} columns={columns} order={all ? order : order.slice(0, limit)}
        sort={sort} changeSort={next => { setSort(next); setSelected(null); }}
        selected={selected} toggleRow={i => setSelected(selected === i ? null : i)}
        rowLabel={i => display(columns[0], rows[i])}
        renderCells={i => columns.map((c, j) => (
          <td key={j} data-number={c.numeric}>{c.cell?.(rows[i]) ?? display(c, rows[i])}</td>
        ))}
        renderDetails={i => (
          <RowFields fields={[
            ...columns.map(c => ({ name: c.name, value: display(c, rows[i]) })),
            ...(extra?.(rows[i]) ?? []),
          ]}>
            {breakdown?.(rows[i])}
          </RowFields>
        )} />
      {limit && rows.length > limit && <Button variant="ghost" size="sm" className="mt-1.5"
        onClick={() => { setAll(!all); setSelected(null); }}>
        {all ? 'Show fewer' : `Show all ${rows.length}`}
      </Button>}
    </div>
  );
}
