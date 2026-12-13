'use client';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { clock, dateTime } from '@/lib/format';
import { Icon } from '../icons';
import { Markdown } from '../Markdown';
import { cx, IconButton, Input, useToast } from '../ui';
import { isHistoricalUpload } from './artifactProse';
import { ArtifactCharts } from './AnswerTable';
import { ReportBlock } from './ReportBlock';
import { CreativeExplorer } from './CreativeExplorer';
import type { RunView } from './runs';
import type { Artifact, ArtifactTabs } from './artifacts';
import { useAgentLabels } from './useAgentLabels';
import styles from './ArtifactPanel.module.css';

const icons = { Report: 'table', Code: 'keyboard', Answer: 'doc' };

type Props = {
  runs: ReadonlyMap<string, RunView>;
  answers: Map<string, Artifact>;
  tabs: ArtifactTabs;
  board: boolean;
  timeline: Artifact[];
  onBoard: () => void;
  visible: boolean;
  narrow: boolean;
  expanded: boolean;
  onExpand: () => void;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
};

export function ArtifactPanel({ runs, answers, tabs, timeline, board, onBoard, visible, narrow, expanded, onExpand, onOpen, onRemove, onClose }: Props) {
  const prefix = useId();
  const boardTitle = useRef<HTMLHeadingElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    if (board) { boardTitle.current?.focus({ preventScroll: true }); return; }
    selected.current?.focus({ preventScroll: true });
    selected.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [visible, tabs, board]);

  function navigate(e: KeyboardEvent<HTMLButtonElement>, id: string) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const index = tabs.ids.indexOf(id);
    const count = tabs.ids.length;
    switch (e.key) {
      case 'ArrowLeft': onOpen(tabs.ids[(index + count - 1) % count]); break;
      case 'ArrowRight': onOpen(tabs.ids[(index + 1) % count]); break;
      case 'Home': onOpen(tabs.ids[0]); break;
      case 'End': onOpen(tabs.ids[count - 1]); break;
      case 'Delete': onRemove(id); break;
      default: return;
    }
    e.preventDefault();
  }

  if (!board && !tabs.active) return null;
  return (
    <aside aria-label="Artifacts" hidden={!visible} className={styles.panel} data-full={narrow || expanded}>
      <header className={styles.header}>
        {board ? (
          <h2 tabIndex={-1} ref={boardTitle} className="ml-3 flex flex-1 items-center gap-2 text-sm font-medium outline-none">
            <Icon name="layers" size={17} />Artifact board
          </h2>
        ) : <button type="button" onClick={onBoard} className={styles.back} aria-label="All artifacts">
          <Icon name="chevronLeft" size={15} />All artifacts
        </button>}
        <div role="tablist" hidden={board} aria-label="Open artifacts" className={styles.tabs}>
          {tabs.ids.map(id => {
            const answer = answers.get(id)!;
            const active = tabs.active === id;
            return (
              <div key={id} role="presentation" className={styles.tab} data-active={active}>
                <button type="button" id={prefix + '-tab-' + id} ref={active ? selected : undefined}
                  role="tab" aria-keyshortcuts="Delete" aria-selected={active} aria-controls={prefix + '-answer-' + id}
                  tabIndex={active ? 0 : -1} title={answer.title} className="focus-ring-inset"
                  onKeyDown={e => navigate(e, id)} onClick={() => onOpen(id)}>
                  <Icon name={icons[answer.kind]} size={15} className="shrink-0" />
                  <span className="truncate">{answer.title}</span>
                </button>
                <IconButton size="sm" label={'Close tab ' + answer.title} tabIndex={-1} onClick={() => onRemove(id)}>
                  <Icon name="x" size={14} />
                </IconButton>
              </div>
            );
          })}
        </div>
        <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
        {!narrow && <IconButton label={expanded ? 'Collapse artifacts' : 'Expand artifacts'} onClick={onExpand}>
          <Icon name={expanded ? 'sidebar' : 'expand'} size={16} />
        </IconButton>}
        <IconButton label={narrow ? 'Back to chat' : 'Close artifacts panel'} onClick={onClose}>
          <Icon name="x" size={18} />
        </IconButton>
      </header>
      <ArtifactBoard board={board} timeline={timeline} tabs={tabs} onOpen={onOpen} />
      {/* Keep each report's view, selections and scroll position while moving between tabs. */}
      {tabs.ids.map(id => (
        <div key={id} id={prefix + '-answer-' + id} aria-labelledby={prefix + '-tab-' + id}
          role="tabpanel" hidden={board || tabs.active !== id} tabIndex={0} className={cx(styles.page, 'scroll-y focus-ring-inset')}>
          <AnswerContent run={runs.get(id)} visible={visible && !board && tabs.active === id} answer={answers.get(id)!} />
        </div>
      ))}
    </aside>
  );
}

function ArtifactBoard({ timeline, board, tabs, onOpen }: Pick<Props, 'timeline' | 'board' | 'tabs' | 'onOpen'>) {
  const { label } = useAgentLabels();
  const [query, setQuery] = useState('');
  const search = query.trim().toLocaleLowerCase();
  const groups = new Map<string, Artifact[]>();
  for (const item of timeline) {
    const { title, kind, message } = item;
    if (search && ![title, kind, label(message.agentId)].some(s => s.toLocaleLowerCase().includes(search))) continue;
    const day = new Date(message.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
    const group = groups.get(day);
    if (group) group.push(item);
    else groups.set(day, [item]);
  }
  return (
    <section hidden={!board} aria-label="Artifacts in this chat" className={cx(styles.page, 'scroll-y')}>
      <div className={styles.timeline}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <h3 className="font-display text-[23px]">This conversation</h3>
          <span className="text-xs text-muted">{timeline.length} {timeline.length === 1 ? 'item' : 'items'}</span>
        </div>
        {(timeline.length > 4 || query) && <div className="relative mb-5">
          <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-2.5 text-muted" />
          <Input type="search" aria-label="Search artifacts by title or agent" className="pl-9" placeholder="Search by title or agent"
            value={query} onChange={e => setQuery(e.target.value)} />
        </div>}
        {!groups.size && <p role="status" className="text-sm text-muted">No matching artifacts in this conversation.</p>}
        {Array.from(groups, ([date, items]) => <div key={date}>
          <h4 className={styles.day}>{date}</h4>
          <ol>
            {items.map(item => {
              const { message, title, kind } = item;
              const latest = item === timeline[0];
              return <li key={message.id}>
                <button type="button" className={styles.entry} data-latest={latest} onClick={() => onOpen(message.id)}>
                  <span className={styles.marker}><Icon name={icons[kind]} size={17} /></span>
                  <span className="min-w-0">
                    <span className={styles.meta}>
                      <time dateTime={message.createdAt}>{clock(message.createdAt)}</time>
                      <span>·</span><span>{label(message.agentId)}</span>
                      {latest && <span className={styles.latest}>Latest</span>}
                      {tabs.ids.includes(message.id) && <span>· Open</span>}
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

function AnswerContent({ answer: { message, kind, selection, revision, creativeUpdates }, run, visible }: { answer: Artifact; run?: RunView; visible: boolean }) {
  const { label } = useAgentLabels();
  const toast = useToast();
  const [source, setSource] = useState(false);
  const current = revision ?? selection;
  const historicalUpload = isHistoricalUpload(selection);
  const showCreative = !!creativeUpdates?.length || (!historicalUpload && !current?.historical);
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.content);
      toast('ok', 'Answer copied');
    } catch {
      toast('danger', 'Clipboard unavailable. Select and copy the text instead.');
    }
  }
  return (
    <div className={styles.document}>
      <div className="mb-5 flex items-center gap-1 text-xs text-muted">
        <span className="mr-auto truncate" title={dateTime(message.createdAt)}>
          <span className="font-medium text-fg">{label(message.agentId)}</span> · {dateTime(message.createdAt)}
        </span>
        <button type="button" aria-pressed={source} className={cx('h-7 rounded-md px-2 hover:bg-hover hover:text-fg', source && 'bg-sunken text-fg')}
          onClick={() => setSource(!source)}>{historicalUpload?'Original text':'Source'}</button>
        {(!historicalUpload || source) && <IconButton label="Copy answer" size="sm" onClick={copy}><Icon name="copy" size={15} /></IconButton>}
      </div>
      <div hidden={source}>
        <ArtifactCharts startWithChart={!current}>
          <ReportBlock conversation={message.conversationId} selection={current} evidence={selection} active={visible && !source}>
            {showCreative && <CreativeExplorer updates={creativeUpdates} conversation={message.conversationId} run={run} visible={visible && !source} />}
            {!historicalUpload && <Markdown text={message.content} artifact="panel" />}
          </ReportBlock>
        </ArtifactCharts>
      </div>
      {source && <pre className={styles.source} aria-label={'Original ' + kind.toLowerCase()}>{message.content}</pre>}
    </div>
  );
}
