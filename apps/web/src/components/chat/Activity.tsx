'use client';
import { useState } from 'react';
import { duration } from '@/lib/format';
import { useAgentLabels } from './useAgentLabels';
import { Icon } from '../icons';
import { CodeBlock, cx, Spinner } from '../ui';
import { toolLabel, type RunView, type ToolView } from './runs';

type Step = { kind: 'tool'; tool: ToolView } | { kind: 'route'; to: string; from: string };

function steps(run: RunView): Step[] {
  const s: Step[] = run.tools.map((tool) => ({ kind: 'tool', tool }));
  // A route is reported right after its route_to_agent tool; show it as the last step.
  for (const r of run.routes) s.push({ kind: 'route', from: r.fromAgentId, to: r.toAgentId });
  return s;
}

/** Working indicator: a small breathing mark. */
export function WorkingMark() {
  return <span className="relative flex h-4 w-4 items-center justify-center" aria-hidden="true"><span className="pulse h-2 w-2 rounded-full bg-accent" /></span>;
}

/**
 * One collapsed line for a run's tool activity. While working it names the current step;
 * when finished it reads "Worked for 14s · 4 steps" and expands to the step list.
 */
export function ActivityLine({ run, doneLabel, extra }: { run: RunView; doneLabel?: string; extra?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const list = steps(run);
  const live = run.status === 'running';
  if (!live && list.length === 0 && !extra) return null;
  const current = [...run.tools].reverse().find((t) => t.status === 'running');
  const ms = run.durationMs ?? run.tools.reduce((a, t) => a + (t.durationMs ?? 0), 0);
  const errors = run.status === 'failed' ? run.tools.filter((t) => t.status === 'error').length : 0;
  const label = live
    ? (run.resuming && !list.length && !run.text ? 'Resuming from saved work…' : current ? toolLabel(current.name, true, current.input) : run.text ? 'Writing…' : 'Thinking…')
    : doneLabel ?? `Worked for ${ms >= 1000 ? `${Math.max(1, Math.round(ms / 1000))}s` : duration(ms)}`;
  const count = list.length;

  return (
    <div className="text-[13.5px]">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={count === 0 && !extra}
        className="group -ml-1 inline-flex max-w-full items-center gap-2 rounded-md px-1 py-0.5 text-muted hover:text-fg disabled:cursor-default disabled:hover:text-muted">
        {live ? <WorkingMark /> : <Icon name={errors ? 'alert' : 'sparkle'} size={14} className={errors ? 'text-warn' : 'text-faint'} />}
        <span className="truncate">{label}</span>
        {count > 0 && <span className="shrink-0 text-faint">· {count} step{count === 1 ? '' : 's'}{errors ? `, ${errors} failed` : ''}</span>}
        {(count > 0 || extra) && <Icon name="chevron" size={12} className={cx('shrink-0 text-faint transition-transform', open && 'rotate-90')} />}
      </button>
      {open && (
        <div className="fade-in mt-1.5 border-l border-line pl-4">
          <ol className="flex flex-col">
            {list.map((s, i) => <li key={i}>{s.kind === 'tool' ? <ToolStep tool={s.tool} /> : <RouteStep from={s.from} to={s.to} />}</li>)}
          </ol>
          {extra && <div className="pb-1 pt-1.5 text-[13px] text-muted">{extra}</div>}
        </div>
      )}
    </div>
  );
}

export function ToolStep({ tool }: { tool: ToolView }) {
  const [open, setOpen] = useState(false);
  const running = tool.status === 'running', stopped = tool.status === 'interrupted', err = tool.status === 'error';
  const detail = tool.input !== undefined || !!tool.outputPreview;
  return (
    <div>
      <button type="button" aria-expanded={detail ? open : undefined} onClick={() => detail && setOpen((o) => !o)}
        className={cx('flex w-full items-center gap-2 rounded-md py-1 text-left', detail ? 'hover:text-fg' : 'cursor-default')}>
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          {running ? <Spinner size={12} className="text-muted" /> : stopped ? <Icon name="stop" size={12} className="text-faint" /> : <Icon name={err ? 'xCircle' : 'check'} size={13} className={err ? 'text-danger' : 'text-ok'} />}
        </span>
        <span className={cx('min-w-0 flex-1 truncate', err ? 'text-danger' : 'text-fg/85')}>{stopped ? tool.name + ' (interrupted)' : toolLabel(tool.name, running, tool.input)}{err && ' (failed)'}</span>
        {tool.durationMs !== undefined && <span className="tabular shrink-0 text-[12px] text-faint">{duration(tool.durationMs)}</span>}
      </button>
      {open && (
        <div className="mb-2 ml-6 flex flex-col gap-1.5">
          <span className="font-mono text-[11.5px] text-faint">{tool.name}</span>
          {tool.input !== undefined && <CodeBlock value={tool.input} maxH="max-h-40" />}
          {tool.outputPreview && <><span className="text-[12px] text-muted">Result preview</span><CodeBlock value={tool.outputPreview} maxH="max-h-40" /></>}
        </div>
      )}
    </div>
  );
}

function RouteStep({ from, to }: { from: string; to: string }) {
  const { label } = useAgentLabels();
  return (
    <p className="flex items-center gap-2 py-1">
      <span className="flex h-4 w-4 shrink-0 items-center justify-center"><Icon name="route" size={13} className="text-accent" /></span>
      <span className="text-fg/85">{label(from)} asked {label(to)}</span>
    </p>
  );
}
