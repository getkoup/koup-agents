'use client';
import { cx, Dot } from '../ui';
import type { Brief } from './api';
import { briefState, scheduleText } from './format';

export function BriefList({ briefs, selectedId, onSelect, showPeople }: { briefs: Brief[]; selectedId?: string; onSelect: (b: Brief) => void; showPeople?: boolean }) {
  return (
    <ul className="flex flex-col gap-px">
      {briefs.map((b) => {
        const st = briefState(b), last = b.lastReport;
        const unread = b.mine && last?.unread;
        return (
          <li key={b.id}>
            <button type="button" aria-current={b.id === selectedId ? 'true' : undefined} onClick={() => onSelect(b)}
              className={cx('focus-ring-inset flex w-full flex-col gap-0.5 rounded-xl px-3 py-2.5 text-left transition-colors', b.id === selectedId ? 'bg-active' : 'hover:bg-hover')}>
              <span className="flex w-full items-center gap-2">
                <span className={cx('min-w-0 flex-1 truncate text-[14px]', unread ? 'font-semibold' : 'font-medium')}>{b.client.name}</span>
                {unread && <span className="inline-flex items-center gap-1.5 text-[12px] text-muted"><Dot tone="accent" />New</span>}
              </span>
              {showPeople && <span className="text-[12.5px] text-fg">{b.mine ? 'You' : b.recipient.name}</span>}
              <span className="text-[12.5px] text-muted">{scheduleText(b)}</span>
              <span className="text-[12px] text-muted">{last?.status === 'running' ? 'Preparing a report' : last?.status === 'failed' && b.status === 'active' ? `Last run failed. ${st.line}` : st.line}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
