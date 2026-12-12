'use client';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { dateTime } from '@/lib/format';
import { Icon } from '../icons';
import { Markdown } from '../Markdown';
import { cx, IconButton, MenuItem, MenuPanel, usePopover, useToast } from '../ui';
import { isHistoricalUpload } from './artifactProse';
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
  visible: boolean;
  narrow: boolean;
  expanded: boolean;
  onExpand: () => void;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
};

export function ArtifactPanel({ runs, answers, tabs, visible, narrow, expanded, onExpand, onOpen, onRemove, onClose }: Props) {
  const prefix = useId();
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    selected.current?.focus({ preventScroll: true });
    selected.current?.parentElement?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [visible, tabs]);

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

  if (!tabs.active) return null;
  return (
    <aside aria-label="Artifacts" hidden={!visible} className={styles.panel} data-full={narrow || expanded}>
      <header className={styles.header}>
        <div role="tablist" aria-label="Open artifacts" className={styles.tabs}>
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
        {visible && <AnswerPicker answers={answers} tabs={tabs} onOpen={onOpen} />}
        <span aria-hidden="true" className="mx-1 h-4 w-px shrink-0 bg-line-strong" />
        {!narrow && <IconButton label={expanded ? 'Collapse artifacts' : 'Expand artifacts'} onClick={onExpand}>
          <Icon name={expanded ? 'sidebar' : 'expand'} size={16} />
        </IconButton>}
        <IconButton label={narrow ? 'Back to chat' : 'Close artifacts panel'} onClick={onClose}>
          <Icon name="x" size={18} />
        </IconButton>
      </header>
      {/* Keep each report's view, selections and scroll position while moving between tabs. */}
      {tabs.ids.map(id => (
        <div key={id} id={prefix + '-answer-' + id} aria-labelledby={prefix + '-tab-' + id}
          role="tabpanel" hidden={tabs.active !== id} tabIndex={0} className={cx(styles.page, 'scroll-y focus-ring-inset')}>
          <AnswerContent run={runs.get(id)} visible={visible && tabs.active === id} answer={answers.get(id)!} />
        </div>
      ))}
    </aside>
  );
}

function AnswerPicker({ answers, tabs, onOpen }: Pick<Props, 'answers' | 'tabs' | 'onOpen'>) {
  const pop = usePopover();
  const { label } = useAgentLabels();
  return (
    <>
      <IconButton ref={pop.triggerRef} label="Open an answer from this chat" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle}>
        <Icon name="plus" size={17} />
      </IconButton>
      {pop.open && <MenuPanel panelRef={pop.ref} label="Answers in this chat" className={styles.menu}>
        <p className="px-2.5 py-2 text-xs font-medium text-muted">Answers in this chat</p>
        {Array.from(answers.values()).reverse().map(({ message, title, kind }, i) => (
          <MenuItem key={message.id} icon={icons[kind]} autoFocus={i === 0}
            hint={label(message.agentId) + ' · ' + dateTime(message.createdAt)}
            right={tabs.ids.includes(message.id) && <span className="text-xs text-muted">{tabs.active === message.id ? 'Active' : 'Open'}</span>}
            onClick={() => { pop.close(); onOpen(message.id); }}>
            <span className="block truncate">{title}</span>
          </MenuItem>
        ))}
      </MenuPanel>}
    </>
  );
}

function AnswerContent({ answer: { message, kind, selection, revision, creativeUpdates }, run, visible }: { answer: Artifact; run?: RunView; visible: boolean }) {
  const { label } = useAgentLabels();
  const toast = useToast();
  const [source, setSource] = useState(false);
  const current = revision ?? selection;
  const historicalUpload = isHistoricalUpload(selection);
  const showCreative = !!creativeUpdates?.length || (!historicalUpload && (!current || current.hideDeck ||
    current.links.some(l=>l.name==='creative_performance') && !current.historical));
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
        <ReportBlock conversation={message.conversationId} selection={revision ?? selection} evidence={selection} active={visible && !source}>
          {showCreative && <CreativeExplorer updates={creativeUpdates} conversation={message.conversationId} run={run} visible={visible && !source} />}
          {!historicalUpload && <Markdown text={message.content} />}
        </ReportBlock>
      </div>
      {source && <pre className={styles.source} aria-label={'Original ' + kind.toLowerCase()}>{message.content}</pre>}
    </div>
  );
}
