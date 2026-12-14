'use client';
import { useMemo, useState } from 'react';
import { Button, cx } from '../ui';
import { diffCounts, lineDiff, withContext, type DiffLine } from './diff';

/** Unified line diff. Removed lines are struck through and marked for screen readers. */
export function DiffView({ before, after, beforeLabel = 'Current', afterLabel = 'Proposed', context = 2, className }: {
  before: string; after: string; beforeLabel?: string; afterLabel?: string; context?: number; className?: string;
}) {
  const lines = useMemo(() => lineDiff(before, after), [before, after]);
  return <DiffLines lines={lines} beforeLabel={beforeLabel} afterLabel={afterLabel} context={context} className={className} />;
}

export function DiffLines({ lines, beforeLabel, afterLabel, context = 2, className }: {
  lines: DiffLine[]; beforeLabel: string; afterLabel: string; context?: number; className?: string;
}) {
  const [full, setFull] = useState(false);
  const { added, removed } = diffCounts(lines);
  const rows = full ? lines : withContext(lines, context);
  const hidden = rows.some(r => r.kind === 'gap');
  return (
    <figure className={cx('min-w-0 overflow-hidden rounded-xl border border-line bg-surface', className)}>
      <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2 text-[12px] text-muted">
        <span><span className="text-danger">−</span> {beforeLabel}</span>
        <span><span className="text-ok">+</span> {afterLabel}</span>
        <span className="tabular ml-auto">{added || removed ? `${added} added · ${removed} removed` : 'No changes'}</span>
        {(hidden || full) && <Button size="sm" variant="ghost" className="-my-1" onClick={() => setFull(f => !f)}>{full ? 'Show changes only' : 'Show everything'}</Button>}
      </figcaption>
      <ol className="max-h-[420px] overflow-auto py-1 font-mono text-[12px] leading-relaxed" aria-label={`Differences between ${beforeLabel} and ${afterLabel}`}>
        {rows.map((r, i) => r.kind === 'gap'
          ? <li key={i} className="px-3 py-0.5 text-faint">⋯ {r.count} unchanged {r.count === 1 ? 'line' : 'lines'}</li>
          : <li key={i} className={cx('flex gap-2 whitespace-pre-wrap px-3 [overflow-wrap:anywhere]',
            r.kind === 'add' && 'bg-ok-soft', r.kind === 'del' && 'bg-danger-soft text-muted line-through decoration-danger/50')}>
            <span aria-hidden="true" className={cx('w-3 shrink-0 select-none', r.kind === 'add' ? 'text-ok' : r.kind === 'del' ? 'text-danger' : 'text-faint')}>
              {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : ' '}
            </span>
            <span className="sr-only">{r.kind === 'add' ? 'Added: ' : r.kind === 'del' ? 'Removed: ' : ''}</span>
            <span className="min-w-0 flex-1">{r.text || ' '}</span>
          </li>)}
      </ol>
    </figure>
  );
}

/** A server-made unified diff (the 409 StaleConflict `diff`). Shown as text; never parsed into actions. */
export function RawDiff({ diff }: { diff: string }) {
  return (
    <pre className="max-h-[320px] overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-sunken px-3.5 py-3 font-mono text-[12px] leading-relaxed [overflow-wrap:anywhere]">
      {diff.split('\n').map((l, i) => (
        <span key={i} className={cx('block', l.startsWith('+') && !l.startsWith('+++') && 'text-ok', l.startsWith('-') && !l.startsWith('---') && 'text-danger')}>{l || ' '}</span>
      ))}
    </pre>
  );
}
