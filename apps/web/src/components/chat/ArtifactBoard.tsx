'use client';
import { useState } from 'react';
import { clock } from '@/lib/format';
import { Icon } from '../icons';
import { cx, Input } from '../ui';
import { pinnedTimeline, type Artifact, type ArtifactTabs } from './artifacts';
import styles from './ArtifactPanel.module.css';

export const artifactIcons = { Report: 'table', Code: 'keyboard', Answer: 'doc' };

export function ArtifactBoard({ timeline, answers, board, tabs, onOpen, label }: {
  timeline: Artifact[];
  answers: ReadonlyMap<string,Artifact>;
  board: boolean;
  tabs: ArtifactTabs;
  onOpen: (id: string) => void;
  label: (id: string | null) => string;
}) {
  const [query, setQuery] = useState('');
  const [onlyPinned,setOnlyPinned] = useState(false);
  if (!timeline.length) return <section hidden={!board} aria-label="Artifacts in this chat" className={cx(styles.page,'scroll-y')}>
    <div className={styles.timeline}>
      <div className="mb-4 grid size-10 place-items-center rounded-xl bg-accent-soft text-accent"><Icon name="layers" size={20}/></div>
      <h3 className="font-display text-[23px]">Save a view from this chat</h3>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-muted" role="status">No saved artifacts yet. Choose <strong className="font-medium text-fg">Save as artifact</strong> below a reply, say “Save this”, or start a new request with <code>/artifact</code>.</p>
      <p className="my-5 rounded-xl border border-line bg-surface px-4 py-3 text-sm"><code className="text-accent">/artifact</code> Compare bookings by lead source for the past 7 days</p>
      <p className="text-sm leading-relaxed text-muted">Pin a view to find it in your private library. Refresh a connected report to keep a new version alongside the original.</p>
    </div>
  </section>;
  const search = query.trim().toLocaleLowerCase();
  const groups = new Map<string, Artifact[]>();
  const entries = onlyPinned ? pinnedTimeline(timeline,answers) : timeline;
  for (const item of entries) {
    const { title, kind, message } = item;
    if (search && ![title, kind, label(message.agentId)].some(s => s.toLocaleLowerCase().includes(search))) continue;
    const day = new Date(item.view?.createdAt ?? message.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
    const group = groups.get(day);
    if (group) group.push(item);
    else groups.set(day, [item]);
  }
  return (
    <section hidden={!board} aria-label="Artifacts in this chat" className={cx(styles.page, 'scroll-y')}>
      <div className={styles.timeline}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="font-display text-[23px]">This conversation</h3>
          <button type="button" aria-pressed={onlyPinned} className={cx('ml-auto rounded-lg px-2 py-1.5 text-xs',
            onlyPinned ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover')} onClick={() => setOnlyPinned(!onlyPinned)}>Pinned</button>
          <span className="text-xs text-muted">{entries.length} {entries.length === 1 ? 'item' : 'items'}</span>
        </div>
        <div className="relative mb-5">
          <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-2.5 text-muted" />
          <Input type="search" aria-label="Search artifacts by title or agent" className="pl-9" placeholder="Search by title or agent"
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        {!groups.size && <p role="status" className="text-sm text-muted">No matching artifacts in this conversation.</p>}
        {Array.from(groups, ([date, items]) => <div key={date}>
          <h4 className={styles.day}>{date}</h4>
          <ol>
            {items.map(item => {
              const { message, title, kind } = item;
              const time = item.view?.createdAt ?? message.createdAt;
              const latest = message.id === timeline[0].message.id;
              return <li key={message.id}>
                <button type="button" className={styles.entry} data-latest={latest}
                  onClick={() => onOpen(message.id)}>
                  <span className={styles.marker}><Icon name={artifactIcons[kind]} size={17} /></span>
                  <span className="min-w-0">
                    <span className={styles.meta}>
                      <time dateTime={time}>{clock(time)}</time>
                      <span>·</span><span>{label(message.agentId)}</span>
                      {latest && <span className={styles.latest}>Latest</span>}
                      {item.view?.pinned && <span>· Pinned</span>}
                      {!item.view && <span>· Preview</span>}
                      {item.history && item.history.length > 1 && <span>· {item.history.length} views</span>}
                      {(item.history ?? [message.id]).some(id => tabs.ids.includes(id)) && <span>· Open</span>}
                    </span>
                    <span className={styles.title}>{title}</span>
                  </span>
                  <Icon name="chevron" size={16} className="self-center text-faint" />
                </button>
              </li>;
            })}
          </ol>
        </div>)}
      </div>
    </section>
  );
}
