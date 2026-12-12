'use client';
import type { Card, CardStatus } from '@koup-agents/contracts';
import { KIND_LABEL, STATUS_LABEL } from '@/lib/format';
import { CodeBlock, Disclosure, Dot, Facts, cx, type Tone } from '../ui';

export const STATUS_TONE: Record<CardStatus, Tone> = {
  queued: 'neutral', running: 'accent', waiting_child: 'warn', waiting_human: 'warn', done: 'ok', failed: 'danger', cancelled: 'lock',
};

/** Quiet status: a dot and words. */
export function StatusText({ status, className }: { status: CardStatus; className?: string }) {
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px]', status === 'failed' ? 'text-danger' : 'text-muted', className)}>
      <Dot tone={STATUS_TONE[status]} pulse={status === 'running'} />{STATUS_LABEL[status]}
    </span>
  );
}
export const StatusBadge = StatusText;
export function KindText({ kind }: { kind: Card['kind'] }) { return <span className="text-[12.5px] text-muted">{KIND_LABEL[kind]}</span>; }
export const KindBadge = KindText;

export function JsonBlock({ value, label, defaultOpen = false, maxH = 'max-h-64' }: { value: unknown; label: string; defaultOpen?: boolean; maxH?: string }) {
  return <Disclosure label={label} defaultOpen={defaultOpen}><CodeBlock value={value} maxH={maxH} /></Disclosure>;
}
export function KeyValues({ rows }: { rows: [string, React.ReactNode][] }) { return <Facts rows={rows} />; }
