'use client';
import type { ReactNode } from 'react';
import { Icon } from '../icons';
import type { RunView } from './runs';

export function WorkingMark() {
  return <span aria-hidden="true" className="inline-block size-1.5 shrink-0 rounded-full bg-accent" />;
}

/** Only describe the work. Tool arguments, query names and previews can contain private data. */
export function progressLabel(run: RunView): string {
  const current = run.tools.findLast(t => t.status === 'running');
  switch (current?.name) {
    case 'booking_counts': return 'Checking bookings';
    case 'report': return 'Preparing your report';
    case 'query_data':
    case 'describe_data': return 'Checking the numbers';
    case 'list_clients':
    case 'resolve_client': return 'Finding the right client';
    case 'route_to_agent':
    case 'handoff':
    case 'ask_specialist': return 'Asking a specialist';
    case 'get_card':
    case 'read_board': return 'Reviewing tasks';
    case 'read_client_group': return 'Reading client messages';
  }
  if (run.text) return 'Writing your answer';
  if (run.resuming && !run.tools.length) return 'Picking up where I left off';
  return run.agentId === 'mother' ? 'Reviewing your request' : 'Working on your request';
}

/** Once the answer starts streaming it provides its own progress. Keep handoff notes accessible. */
export function ActivityLine({ run, doneLabel, extra }: { run: RunView; doneLabel?: string; extra?: ReactNode }) {
  if (doneLabel) {
    const handoff = <span className="inline-flex items-center gap-2"><Icon name="route" size={14} />{doneLabel}</span>;
    return extra ? (
      <details className="group/route text-[13px] text-muted">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 hover:text-fg">
          {handoff}<Icon name="chevron" size={12} className="group-open/route:rotate-90" />
        </summary>
        <div className="mt-1 break-words pl-5">{extra}</div>
      </details>
    ) : <div className="text-[13px] text-muted">{handoff}</div>;
  }
  if (run.status !== 'running' || run.text.trim()) return null;
  return <p role="status" className="flex items-center gap-2 text-[13.5px] text-muted"><WorkingMark />{progressLabel(run)}</p>;
}
