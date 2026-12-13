'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import type { AgentId } from '@koup-agents/contracts';
import { useApp } from '../AppProvider';
import { Icon } from '../icons';
import { cx, Dot, IconButton, LoadingBlock, useOverlay } from '../ui';
import { type Panel } from './commands';
import { ActivityPanel, type useMyWork } from './LiveWork';
import { MOTHER, usableAgent } from './Composer';
import type { ChatState } from './runs';
import { useAgentLabels } from './useAgentLabels';

const BriefPanel = dynamic(() => import('@/components/briefs/BriefPanel'), {
  loading: () => <div className="p-4"><LoadingBlock /></div>,
});

type Work = ReturnType<typeof useMyWork>;
type PanelProps = { narrow: boolean; panel: Panel | null; work: Work; chat: ChatState; conversationId?: string; client?: string; onAgent: (id: AgentId) => void; pinned: AgentId | null; busy: boolean; close: () => void };

export function ChatTools({ panel, work, toggle, running, children }: { children?: ReactNode; panel: Panel | null; work: Work; toggle: (p: Panel) => void; running: boolean }) {
  const count = work.running || (running ? 1 : 0);
  const queued = work.cards.filter(c => c.status === 'queued').length;
  const activity = count ? count + ' running' : queued ? queued + ' queued' : '';
  return (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {children}
      <IconButton label="My specialists" onClick={() => toggle('agents')} aria-pressed={panel === 'agents'} className={cx(panel === 'agents' && 'bg-hover text-fg')}><Icon name="bot" size={17} /></IconButton>
      <IconButton label="Client briefs" onClick={() => toggle('brief')} aria-pressed={panel === 'brief'} className={cx(panel === 'brief' && 'bg-hover text-fg')}><Icon name="doc" size={17} /></IconButton>
      <button type="button" aria-label={activity ? 'Agent activity, ' + activity : 'Agent activity'} aria-expanded={panel === 'status'} onClick={() => toggle('status')}
        className={cx('flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium transition-colors', activity ? 'border-accent-line bg-accent-soft text-accent' : 'border-line text-muted hover:bg-hover', panel === 'status' && !activity && 'bg-hover')}>
        {activity ? <><Dot tone="accent" />{activity}</> : <><Icon name="clock" size={14} /><span className="hidden @lg:inline">Activity</span></>}
      </button>
    </div>
  );
}

export function ChatPanel({ narrow, panel, work, chat, conversationId, client, onAgent, pinned, busy, close }: PanelProps) {
  const cardOpen = useSearchParams().has('card');
  const overlay = useOverlay(narrow && !!panel && !cardOpen, close);
  if (!panel) return null;
  return (
    <>
      {narrow && <button type="button" tabIndex={-1} aria-label="Dismiss side panel" onClick={close} className="absolute inset-0 z-20 bg-[var(--scrim)]" />}
      <div ref={overlay} role={narrow ? 'dialog' : 'complementary'} aria-modal={narrow || undefined}
        aria-label={panel === 'brief' ? 'Client briefs' : panel === 'status' ? 'Agent activity' : 'Your team'} tabIndex={-1}
        className={cx('slide-in z-30 flex min-h-0 shrink-0 flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-pop outline-none',
          narrow ? 'absolute inset-y-2 right-2 w-[min(520px,calc(100%-1rem))]' : 'my-3 mr-3', !narrow && (panel === 'brief' ? 'w-[45%] max-w-[650px]' : 'w-[36%] min-w-[310px] max-w-[415px]'))}>
        {panel === 'status' && <ActivityPanel work={work} chat={chat} conversationId={conversationId} close={close} />}
        {panel === 'agents' && <AgentList pinned={pinned} busy={busy} onAgent={id => { onAgent(id); close(); }} close={close} />}
        {panel === 'brief' && <BriefPanel client={client} onClose={close} />}
      </div>
    </>
  );
}

function AgentList({ close, onAgent, pinned, busy }: Pick<PanelProps, 'onAgent' | 'close' | 'pinned' | 'busy'>) {
  const { agents, session } = useApp();
  const { personal, label } = useAgentLabels();
  const choices = agents.filter(a => a.kind === 'ai' && a.accessGroup && usableAgent(a));
  return (
    <>
      <header className="flex items-center gap-2 border-b border-line px-4 py-3">
        <Icon name="bot" className="text-muted" />
        <h2 className="flex-1 font-medium">Your team</h2>
        <IconButton size="sm" label="Close specialists" onClick={close}><Icon name="x" /></IconButton>
      </header>
      <div className="scroll-y min-h-0 flex-1 px-2 py-3">
        {pinned && <p className="px-2.5 pb-2 text-[13px] text-muted">Pinned to {label(pinned)}. Choosing another agent starts a new chat. Your draft stays here.</p>}
        {choices.map(a => (
          <button key={a.id} type="button" disabled={busy || !!session.viewingAs} onClick={() => onAgent(a.id)}
            className="flex w-full items-start gap-2.5 rounded-xl p-2.5 text-left text-[13px] enabled:hover:bg-hover">
            <span className={cx('grid size-7 shrink-0 place-items-center rounded-lg', a.id === MOTHER ? 'bg-accent-soft text-accent' : 'bg-sunken text-muted')}>
              <Icon name={a.id === MOTHER ? 'sparkle' : 'bot'} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-medium">{a.id === MOTHER ? personal : a.name}</span>
                <span className="text-xs text-muted">{pinned && a.id !== pinned && 'New chat · '}{a.id === MOTHER ? 'Personal' : a.myLevel === 2 ? 'Ask + assign' : 'Ask'}</span>
              </span>
              <span className="mt-1 block text-[12.5px] text-muted">{a.id === MOTHER ? 'Coordinates work across your specialists and clients.' : a.description}</span>
            </span>
          </button>
        ))}
        {!choices.length && <p className="p-4 text-sm text-muted">No chat agents assigned yet.</p>}
      </div>
      <Link href="/settings/personal" className="flex items-center gap-2 border-t border-line px-4 py-3 text-[13px] text-muted hover:text-fg">
        <Icon name="settings" size={15} />Personal agent settings<Icon name="arrowRight" size={14} className="ml-auto" />
      </Link>
    </>
  );
}
