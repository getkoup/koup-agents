'use client';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ArtifactView } from '@koup-agents/contracts';
import { dateTime } from '@/lib/format';
import { Icon } from '../icons';
import { Markdown } from '../Markdown';
import { Button, cx, IconButton, Input, Select, useToast } from '../ui';
import { isHistoricalUpload } from './artifactProse';
import { ArtifactCharts } from './AnswerTable';
import { ReportBlock } from './ReportBlock';
import { CreativeExplorer } from './CreativeExplorer';
import type { RunView } from './runs';
import type { Artifact, ArtifactTabs } from './artifacts';
import { useAgentLabels } from './useAgentLabels';
import { ArtifactBoard, artifactIcons } from './ArtifactBoard';
import styles from './ArtifactPanel.module.css';

type Actions = {
  busy: boolean;
  error: string | null;
  promote: (message: string, trigger: HTMLButtonElement) => void;
  pin: (view: ArtifactView, pinned: boolean) => void;
  update: (content: string) => Promise<boolean>;
};
type Props = {
  actions?: Actions;
  runs: ReadonlyMap<string, RunView>;
  answers: Map<string, Artifact>;
  tabs: ArtifactTabs;
  board: boolean;
  checking: boolean;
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

export function ArtifactPanel({ runs, answers, actions, tabs, timeline, board, checking, onBoard, visible, narrow, expanded, onExpand, onOpen, onRemove, onClose }: Props) {
  const { label } = useAgentLabels();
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
                  <Icon name={artifactIcons[answer.kind]} size={15} className="shrink-0" />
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
      {checking && <p className="p-4 text-sm text-muted" role="status">Checking access…</p>}
      <ArtifactBoard label={label} board={board && !checking} timeline={timeline} answers={answers} tabs={tabs} onOpen={onOpen} />
      {/* Keep each report's view, selections and scroll position while moving between tabs. */}
      {tabs.ids.map(id => (
        <div key={id} id={prefix + '-answer-' + id} aria-labelledby={prefix + '-tab-' + id}
          role="tabpanel" hidden={checking || board || tabs.active !== id} tabIndex={0} className={cx(styles.page, 'scroll-y focus-ring-inset')}>
          <ViewControls answer={answers.get(id)!} answers={answers} timeline={timeline} actions={actions} onOpen={onOpen} />
          <AnswerContent run={runs.get(id)} visible={visible && !checking && !board && tabs.active === id} answer={answers.get(id)!} />
        </div>
      ))}
    </aside>
  );
}

function ViewControls({ answer, answers, timeline, actions, onOpen }: Pick<Props,'answers'|'timeline'|'actions'|'onOpen'> & {answer:Artifact}) {
  const [adding,setAdding] = useState(false);
  const [text,setText] = useState('');
  const {view,message} = answer;
  if (!view) return <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2 text-xs text-muted">
    Preview of an earlier answer
    {actions && <Button size="sm" disabled={actions.busy} onClick={e => actions.promote(message.id,e.currentTarget)}>Save as artifact</Button>}
  </div>;
  const history = timeline.find(item => item.view?.artifactId === view.artifactId)?.history ?? [];
  const selectedPin = view.pinnedMessageId === message.id;
  const names = {create:'Original', add:'Added', refresh:'Refreshed'};
  return <div className="space-y-2 border-b border-line px-4 py-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      {history.length > 1 && <label className="min-w-0 flex-1 basis-48 text-muted">
        Timeline · {history.length} views
        <Select className="mt-1 w-full !text-xs" value={message.id} onChange={e => onOpen(e.target.value)}>
          {history.map(id => {
            const item = answers.get(id)!;
            return <option key={id} value={id}>{names[item.view!.action]} · {dateTime(item.view!.createdAt)} · {item.title}</option>;
          })}
        </Select>
      </label>}
      {actions && <div className="flex flex-wrap gap-1">
        <Button size="sm" aria-pressed={selectedPin} disabled={actions.busy}
          title={selectedPin ? 'Remove from your pinned library' : 'Pin this view in your private library'}
          onClick={() => actions.pin(view,!selectedPin)}>{selectedPin ? 'Unpin' : view.pinned ? 'Move pin here' : 'Pin'}</Button>
        {!!view.reportSeqs.length && <>
          <Button size="sm" disabled={actions.busy} aria-expanded={adding} onClick={() => setAdding(!adding)}>Add to artifact</Button>
          <Button size="sm" disabled={actions.busy} title="Ask in chat using the same report inputs"
            onClick={() => void actions.update('Refresh this artifact')}>Refresh</Button>
        </>}
      </div>}
    </div>
    {actions && adding && <form className="flex gap-2" onSubmit={async e => {
      e.preventDefault();
      if (text.trim() && await actions.update('Add to this artifact: ' + text.trim())) {
        setAdding(false);
        setText('');
      }
    }}>
      <Input autoFocus className="min-w-0 flex-1" aria-label="What to add" placeholder="What should the agent add?"
        value={text} maxLength={7900} onChange={e => setText(e.target.value)} />
      <Button type="submit" size="sm" disabled={actions.busy || !text.trim()}>Ask in chat</Button>
    </form>}
    {actions?.error && <p role="alert" className="text-danger">{actions.error}</p>}
  </div>;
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
