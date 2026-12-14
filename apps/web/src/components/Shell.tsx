'use client';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Conversation, User } from '@koup-agents/contracts';
import { api, errorMessage, request } from '@/lib/api';
import { agentName, ROLE_LABEL } from '@/lib/format';
import { notifySessionChange, useApp } from './AppProvider';
import { usePrefs } from './Prefs';
import {
  Avatar, cx, IconButton, MenuItem, MenuLabel, MenuPanel, MenuSeparator, Segmented, Spinner, Tag, isMac, modKey, plainName, usePopover, useToast,
} from './ui';
import { Icon, KoupMark } from './icons';
import { focusComposer, onConvAgents, readConvAgents } from './chat/convMeta';
import { LiveWork } from './chat/LiveWork';
import { CardDrawerHost } from './cards/CardDrawer';
import { settingsBadge } from './settings/intelligenceAccess';

export { Avatar } from './ui';

const SupportView = dynamic(() => import('./SupportView').then(m => m.SupportView));

const NAV = [
  { href: '/chats', label: 'Chats', icon: 'chats', match: (p: string) => p.startsWith('/chats') },
  { href: '/library', label: 'Pinned library', icon: 'bookmark', match: (p: string) => p === '/library' },
  { href: '/dashboards', label: 'Dashboards', icon: 'chart', match: (p: string) => p.startsWith('/dashboards') },
  { href: '/briefs', label: 'Briefs', icon: 'calendar', match: (p: string) => p.startsWith('/briefs') },
  { href: '/board', label: 'Task board', icon: 'board', match: (p: string) => p.startsWith('/board') || p.startsWith('/cards') },
  { href: '/approvals', label: 'Approvals', icon: 'shield', match: (p: string) => p.startsWith('/approvals') },
  { href: '/client-groups', label: 'Client groups', icon: 'group', match: (p: string) => p.startsWith('/client-groups') },
];
const OWNER_NAV = [
  { href: '/agents', label: 'Agents', icon: 'bot', match: (p: string) => p.startsWith('/agents') },
  { href: '/activity', label: 'Activity', icon: 'layers', match: (p: string) => p.startsWith('/activity') },
];
const TITLES: [RegExp, string][] = [[/^\/agents/, 'Agents'], [/^\/activity/, 'Activity'], [/^\/dashboards/, 'Dashboards'], [/^\/briefs/, 'Briefs'], [/^\/chats/, 'Chats'], [/^\/library/, 'Pinned library'], [/^\/board/, 'Task board'], [/^\/cards/, 'Card'], [/^\/approvals/, 'Approvals'], [/^\/client-groups/, 'Client groups'], [/^\/settings/, 'Settings']];

export function Shell({ children }: { children: ReactNode }) {
  const { killSwitch, session } = useApp();
  const toast = useToast();
  const [exiting, setExiting] = useState(false);
  async function endPreview() {
    if (!session.viewingAs || exiting) return;
    setExiting(true);
    try {
      await request('DELETE', '/view-as', { body: { previewId: session.viewingAs.previewId } });
      notifySessionChange();
      window.location.replace('/settings/people');
    } catch (e) { setExiting(false); toast('danger', errorMessage(e)); }
  }
  const { sidebarCollapsed: collapsed, setSidebarCollapsed } = usePrefs();
  const sidebarCollapsed = !session.viewingAs && collapsed;
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  const toggleSidebar = useCallback(() => {
    if (matchMedia('(max-width: 767px)').matches) setMobileOpen((o) => !o);
    else setSidebarCollapsed(!sidebarCollapsed);
  }, [sidebarCollapsed, setSidebarCollapsed]);
  const newChat = useCallback(() => { router.push('/'); setTimeout(focusComposer, 60); }, [router]);

  // Global shortcuts. Listed in Settings > Keyboard.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (session.viewingAs) {
        if (e.key === 'Escape') setMobileOpen(false);
        return;
      }
      const mod = isMac() ? e.metaKey : e.ctrlKey;
      const k = e.key.toLowerCase();
      if (mod && e.shiftKey && k === 'o') { e.preventDefault(); newChat(); return; }
      if (mod && !e.shiftKey && k === 'b') { e.preventDefault(); toggleSidebar(); return; }
      if (mod && (e.key === ',' || k === ',')) { e.preventDefault(); router.push('/settings'); return; }
      if (e.key === '/' && !mod && !e.altKey) {
        const t = e.target as HTMLElement | null;
        const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
        if (!typing && document.querySelector('[data-composer]')) { e.preventDefault(); focusComposer(); }
      }
      if (e.key === 'Escape' && mobileOpen) setMobileOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [newChat, toggleSidebar, router, mobileOpen, session.viewingAs]);

  const title = session.viewingAs ? 'Workspace preview' : TITLES.find(([re]) => re.test(pathname))?.[1] ?? '';

  return (
    <div className="flex h-dvh overflow-hidden bg-bg text-fg">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-[70] focus:rounded-lg focus:bg-surface focus:px-3 focus:py-1.5">Skip to content</a>

      {/* Desktop: full sidebar or a quiet icon rail. */}
      <aside aria-label="Sidebar" className={cx('hidden shrink-0 flex-col border-r border-line bg-side md:flex', sidebarCollapsed ? 'w-[52px]' : 'w-[260px]')}>
        {sidebarCollapsed ? <Rail onToggle={toggleSidebar} onNewChat={newChat} /> : <Sidebar onToggle={toggleSidebar} onNewChat={newChat} />}
      </aside>

      {/* Phone: overlay. */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div className="fade-in absolute inset-0 bg-[var(--scrim)]" onClick={() => setMobileOpen(false)} aria-hidden="true" />
          <aside id="sidebar" aria-label="Sidebar" className="slide-in-left absolute inset-y-0 left-0 flex w-[300px] max-w-[86vw] flex-col bg-side shadow-pop">
            <Sidebar onToggle={() => setMobileOpen(false)} onNewChat={newChat} mobile />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-1 px-2 md:hidden">
          <IconButton label="Open sidebar" aria-expanded={mobileOpen} aria-controls="sidebar" onClick={() => setMobileOpen(true)}><Icon name="menu" size={18} /></IconButton>
          <span className="min-w-0 flex-1 truncate text-center text-[14px] font-medium">{title || <span className="inline-flex items-center gap-1.5"><KoupMark size={15} className="text-accent" />Koup Agents</span>}</span>
          {!session.viewingAs && <IconButton label="New chat" onClick={newChat}><Icon name="edit" size={17} /></IconButton>}
        </header>
        {session.viewingAs && (
          <div role="status" className="flex shrink-0 items-center justify-between gap-3 border-b border-line bg-accent-soft px-4 py-2 text-[13px] text-fg">
            <span className="min-w-0 truncate">Viewing as <strong>{plainName(session.user.displayName)}</strong> · Read only</span>
            <button className="shrink-0 font-medium text-accent underline underline-offset-2" disabled={exiting} onClick={() => void endPreview()}>Return to Owner</button>
          </div>
        )}
        {killSwitch?.enabled && (
          <div role="alert" className="flex shrink-0 items-center justify-center gap-2 border-b border-danger/25 bg-danger-soft px-4 py-1.5 text-[12.5px] text-danger">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger" aria-hidden="true" />
            <span className="min-w-0 truncate"><b className="font-semibold">Kill switch is on.</b> Agents are stopped and sending is paused.{killSwitch.reason ? ` Reason: ${killSwitch.reason}` : ''}</span>
            <Link href="/settings/safety" className="shrink-0 font-medium underline underline-offset-2">Details</Link>
          </div>
        )}
        <main id="main" tabIndex={-1} className="relative min-h-0 flex-1 outline-none">
          {session.viewingAs ? (
            !exiting && <SupportView key={pathname} previewId={session.viewingAs.previewId} />
          ) : <>
            {children}
            {pathname !== '/' && !pathname.startsWith('/c/') && <Suspense fallback={null}><LiveWork /></Suspense>}
          </>}
        </main>
      </div>
      {!session.viewingAs && <Suspense fallback={null}><CardDrawerHost /></Suspense>}
    </div>
  );
}

function NavRow({ href, label, icon, active, children, onClick }: { href: string; label: string; icon: string; active: boolean; children?: ReactNode; onClick?: () => void }) {
  return (
    <Link href={href} onClick={onClick} aria-current={active ? 'page' : undefined}
      className={cx('flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] transition-colors', active ? 'bg-active text-fg' : 'text-fg/85 hover:bg-hover hover:text-fg')}>
      <Icon name={icon} size={16} className={active ? 'text-fg' : 'text-muted'} />
      <span className="flex-1 truncate">{label}</span>
      {children}
    </Link>
  );
}

function Sidebar({ onToggle, onNewChat, mobile }: { onToggle: () => void; onNewChat: () => void; mobile?: boolean }) {
  const { session, pendingApprovals, pendingLearning, agents, mock } = useApp();
  const learning = settingsBadge(session, pendingLearning);
  const pathname = usePathname();
  const liaisonLocked = session.agentLevels.liaison < 1;
  const close = mobile ? onToggle : undefined;
  if (session.viewingAs) return <>
    <div className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-2 text-[15px] font-semibold">
      <KoupMark size={18} className="text-accent" />Koup Agents
      {mobile && <IconButton className="ml-auto" label="Close sidebar" onClick={close}><Icon name="x" size={17} /></IconButton>}
    </div>
    <ul aria-label="Workspace layout" className="space-y-1 px-5 py-2 text-[13.5px] text-muted">
      {NAV.map(n => <li key={n.href} className="flex h-8 items-center gap-2.5">
        <Icon name={n.icon} size={16} />{n.label}
        {n.href === '/client-groups' && liaisonLocked && <Icon name="lock" size={13} aria-label="No liaison access" />}
      </li>)}
    </ul>
    <p className="flex-1 border-t border-line px-5 py-4 text-[13px] text-muted">Recent chats are private.</p>
    <div className="flex items-center gap-2 border-t border-line px-4 py-3 text-[13px]">
      <Avatar name={session.user.displayName} size={26} /><span className="truncate">{plainName(session.user.displayName)}</span>
    </div>
  </>;
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-2 pl-4 pr-2">
        <Link href="/" onClick={close} className="flex items-center gap-2 rounded-md text-[15px] font-semibold tracking-[-0.01em]">
          <KoupMark size={18} className="text-accent" />Koup Agents
        </Link>
        {mock && <Link href="/settings/about" onClick={close} title="Served from fixtures, not the live runtime. See Settings > About."><Tag className="!font-normal">mock</Tag></Link>}
        <IconButton label={mobile ? 'Close sidebar' : `Collapse sidebar (${modKey()}+B)`} className="ml-auto" onClick={onToggle}>
          <Icon name={mobile ? 'x' : 'sidebar'} size={17} />
        </IconButton>
      </div>
      <div className="px-2.5 pb-1 pt-1">
        <button type="button" aria-label="New chat" onClick={() => { onNewChat(); close?.(); }}
          className="group flex h-9 w-full items-center gap-2.5 rounded-lg px-2 text-[13.5px] font-medium text-fg hover:bg-hover">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-fg"><Icon name="plus" size={14} strokeWidth={2.2} /></span>
          New chat
          <span className="ml-auto hidden text-[11.5px] font-normal text-faint group-hover:inline">{modKey()} ⇧ O</span>
        </button>
      </div>
      <nav aria-label="Main" className="px-2.5 pb-3">
        <ul className="flex flex-col gap-px">
          {NAV.map((n) => (
            <li key={n.href}>
              <NavRow href={n.href} label={n.label} icon={n.icon} active={n.match(pathname)} onClick={close}>
                {n.href === '/client-groups' && liaisonLocked && <Icon name="lock" size={13} className="text-faint" aria-label="No liaison access" />}
                {n.href === '/approvals' && pendingApprovals > 0 && <span className="tabular min-w-5 rounded-full bg-accent-soft px-1.5 text-center text-[11.5px] font-medium text-accent" aria-label={`${pendingApprovals} pending`}>{pendingApprovals}</span>}
              </NavRow>
            </li>
          ))}
        </ul>
      </nav>
      {session.user.canKillSwitch && (
        <nav aria-label="Owner" className="mx-2.5 border-t border-line pb-2 pt-3">
          <div className="mb-1 px-2 text-[11.5px] font-medium text-faint">Owner</div>
          {OWNER_NAV.map(n => <NavRow key={n.href} {...n} active={n.match(pathname)} onClick={close}>
            {n.href === '/agents' ? <span className="tabular text-xs text-faint">{agents.length}</span> :
              agents.some(a => a.status.running) && <span className="rounded-full bg-accent-soft px-2 text-xs text-accent">{agents.reduce((sum,a) => sum + a.status.running, 0)} running</span>}
          </NavRow>)}
        </nav>
      )}
      <Recents onNavigate={close} />
      <div className="px-2.5 py-1"><NavRow href="/settings" icon="settings" label="Settings" active={pathname.startsWith('/settings')} onClick={close}>
        {learning > 0 && <span className="tabular min-w-5 rounded-full bg-accent-soft px-1.5 text-center text-[11.5px] font-medium text-accent" aria-label={`${learning} learning proposals pending`}>{learning}</span>}
      </NavRow></div>
      <AccountRow onNavigate={close} />
    </>
  );
}

function Rail({ onToggle, onNewChat }: { onToggle: () => void; onNewChat: () => void }) {
  const { pendingApprovals, pendingLearning, session } = useApp();
  const learning = settingsBadge(session, pendingLearning);
  const pathname = usePathname();
  return (
    <div className="flex h-full flex-col items-center gap-1 py-2">
      <IconButton label={`Expand sidebar (${modKey()}+B)`} onClick={onToggle}><Icon name="sidebar" size={17} /></IconButton>
      <button type="button" aria-label="New chat" title="New chat" onClick={onNewChat} className="mb-2 mt-1 flex h-8 w-8 items-center justify-center rounded-full bg-accent text-accent-fg hover:bg-accent-hover">
        <Icon name="plus" size={15} strokeWidth={2.2} />
      </button>
      {[...NAV, ...(session.user.canKillSwitch ? OWNER_NAV : []), {href:'/settings',label:'Settings',icon:'settings',match:(p:string)=>p.startsWith('/settings')}].map((n) => (
        <Link key={n.href} href={n.href} aria-label={n.label} title={n.label} aria-current={n.match(pathname) ? 'page' : undefined}
          className={cx('relative flex h-8 w-8 items-center justify-center rounded-lg', n.match(pathname) ? 'bg-active text-fg' : 'text-muted hover:bg-hover hover:text-fg')}>
          <Icon name={n.icon} size={16} />
          {n.href === '/approvals' && pendingApprovals > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />}
          {n.href === '/settings' && learning > 0 && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />}
        </Link>
      ))}
      <div className="mt-auto"><AccountRow compact /></div>
    </div>
  );
}

/* ------------------------------------------------------------------ Recents */
export function bucket(list: Conversation[]): { label: string; items: Conversation[] }[] {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const t0 = start.getTime(), day = 86400_000;
  const b: { label: string; items: Conversation[] }[] = [{ label: 'Today', items: [] }, { label: 'Yesterday', items: [] }, { label: 'Earlier', items: [] }];
  for (const c of list) {
    const t = new Date(c.updatedAt).getTime();
    (t >= t0 ? b[0] : t >= t0 - day ? b[1] : b[2]).items.push(c);
  }
  return b.filter((x) => x.items.length);
}

export function useConversationActions() {
  const { conversations, setConversations, refreshConversations } = useApp();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const rename = useCallback(async (c: Conversation, title: string) => {
    const t = title.trim().slice(0, 120);
    if (!t || t === c.title) return;
    setConversations((list) => list.map((x) => (x.id === c.id ? { ...x, title: t } : x)));
    try { await api.patchConversation(c.id, { title: t }); } catch (e) {
      setConversations((list) => list.map((x) => (x.id === c.id ? { ...x, title: c.title } : x)));
      toast('danger', `Could not rename: ${errorMessage(e)}`);
    }
  }, [setConversations, toast]);
  const archive = useCallback(async (c: Conversation) => {
    const before = conversations;
    setConversations((list) => list.filter((x) => x.id !== c.id));
    if (pathname === `/c/${c.id}`) router.push('/');
    try {
      await api.patchConversation(c.id, { archived: true });
      toast('neutral', `Archived “${c.title}”`);
    } catch (e) {
      setConversations(() => before);
      toast('danger', `Could not archive: ${errorMessage(e)}`);
      void refreshConversations();
    }
  }, [conversations, setConversations, pathname, router, toast, refreshConversations]);
  return { rename, archive };
}

export function useConvAgents() {
  const [m, setM] = useState<Record<string, string>>({});
  useEffect(() => { setM(readConvAgents()); return onConvAgents(() => setM(readConvAgents())); }, []);
  return m;
}

function Recents({ onNavigate }: { onNavigate?: () => void }) {
  const { conversations, conversationsLoaded } = useApp();
  const groups = useMemo(() => bucket(conversations.slice(0, 60)), [conversations]);
  const agents = useConvAgents();
  return (
    <div className="scroll-y min-h-0 flex-1 px-2.5 pb-2" role="region" aria-label="Recent chats">
      {!conversationsLoaded && <div className="flex flex-col gap-2 px-2 pt-2">{[0, 1, 2, 3, 4].map((i) => <div key={i} className={cx('skeleton h-4', i % 2 ? 'w-2/3' : 'w-5/6')} />)}</div>}
      {conversationsLoaded && groups.length === 0 && <p className="px-2.5 py-2 text-[13px] text-faint">Your chats will show up here.</p>}
      {groups.map((g) => (
        <div key={g.label} className="mb-3">
          <h3 className="px-2.5 pb-1 text-[12px] font-medium text-faint">{g.label}</h3>
          <ul className="flex flex-col gap-px">
            {g.items.map((c) => <ConversationRow key={c.id} c={c} agentId={agents[c.id] ?? c.pinnedAgentId ?? undefined} onNavigate={onNavigate} />)}
          </ul>
        </div>
      ))}
      {conversations.length > 60 && <Link href="/chats" onClick={onNavigate} className="block px-2.5 py-1 text-[12.5px] text-muted hover:text-fg">All chats</Link>}
    </div>
  );
}

export function ConversationRow({ c, agentId, onNavigate }: { c: Conversation; agentId?: string; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { rename, archive } = useConversationActions();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.title);
  const active = pathname === `/c/${c.id}`;
  const commit = () => { setEditing(false); void rename(c, draft); };
  if (editing) {
    return (
      <li>
        <input autoFocus value={draft} maxLength={120} aria-label="Chat title" onChange={(e) => setDraft(e.target.value)} onBlur={commit} onFocus={(e) => e.target.select()}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { e.stopPropagation(); setEditing(false); setDraft(c.title); } }}
          className="h-8 w-full rounded-lg border border-accent bg-surface px-2.5 text-[13.5px] outline-none" />
      </li>
    );
  }
  return (
    <li className={cx('group relative flex h-8 items-center rounded-lg', active ? 'bg-active' : 'hover:bg-hover')}>
      <Link href={`/c/${c.id}`} onClick={onNavigate} aria-current={active ? 'page' : undefined} title={c.title}
        className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 text-[13.5px]">
        <span className={cx('min-w-0 flex-1 truncate', active ? 'text-fg' : 'text-fg/85')}>{c.title}</span>
        {agentId && agentId !== 'mother' && <span className="max-w-[40%] shrink-0 truncate text-[11.5px] text-faint group-focus-within:invisible group-hover:invisible">{agentName(agentId)}</span>}
      </Link>
      <span className={cx('absolute right-1 hidden items-center rounded-md group-focus-within:flex group-hover:flex', active ? 'bg-active' : 'bg-hover')}>
        <IconButton size="sm" className="!h-6 !w-6" label={`Rename “${c.title}”`} onClick={() => { setDraft(c.title); setEditing(true); }}><Icon name="edit" size={13} /></IconButton>
        <IconButton size="sm" className="!h-6 !w-6" label={`Archive “${c.title}”`} onClick={() => void archive(c)}><Icon name="archive" size={13} /></IconButton>
      </span>
    </li>
  );
}

/* ------------------------------------------------------------------ Account */
function AccountRow({ compact, onNavigate }: { compact?: boolean; onNavigate?: () => void }) {
  const { session, switchUser, signInUsers } = useApp();
  const router = useRouter();
  const toast = useToast();
  const pop = usePopover<HTMLDivElement>();
  const [people, setPeople] = useState<User[] | null>(null);
  const [showPeople, setShowPeople] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => { if (!pop.open) setShowPeople(false); }, [pop.open]);
  useEffect(() => {
    if (!showPeople || people) return;
    signInUsers().then(setPeople).catch((e) => setErr(errorMessage(e)));
  }, [showPeople, people, signInUsers]);

  const pick = async (u: User) => {
    if (u.id === session.user.id) { pop.close(); return; }
    setBusy(u.id);
    try { await switchUser(u.id); pop.close(); onNavigate?.(); toast('ok', `Viewing ${plainName(u.displayName)} in read-only mode`); } catch (e) { toast('danger', errorMessage(e)); }
    setBusy(null);
  };
  const go = (href: string) => { pop.close(); onNavigate?.(); router.push(href); };

  return (
    <div ref={wrap} className={cx('relative', compact ? '' : 'shrink-0 border-t border-line p-2')}>
      {pop.open && (
        <MenuPanel panelRef={pop.ref} label="Account" className={cx('absolute bottom-[calc(100%+6px)] w-[260px]', compact ? 'left-1' : 'inset-x-2 w-auto')}>
          <div className="flex items-center gap-2.5 px-2.5 pb-2 pt-1.5">
            <Avatar name={session.user.displayName} size={30} />
            <div className="min-w-0">
              <p className="truncate text-[13.5px] font-medium">{plainName(session.user.displayName)}</p>
              <p className="truncate text-[12px] text-muted">{ROLE_LABEL[session.user.role]} · @{session.user.handle}</p>
            </div>
          </div>
          <MenuSeparator />
          <MenuItem icon="settings" onClick={() => go('/settings')} right={<span className="text-[11.5px] text-faint">{modKey()} ,</span>} autoFocus>Settings</MenuItem>
          {session.user.canKillSwitch && <button type="button" role="menuitem" aria-expanded={showPeople} onClick={() => setShowPeople((s) => !s)}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[13.5px] outline-none hover:bg-hover focus-visible:bg-hover">
            <Icon name="users" size={15} className="text-muted" /><span className="flex-1">View as teammate</span>
            <Icon name="chevron" size={13} className={cx('text-faint transition-transform', showPeople && 'rotate-90')} />
          </button>}
          {session.user.canKillSwitch && showPeople && (
            <div className="mb-1 ml-3 max-h-[260px] overflow-y-auto border-l border-line pl-1">
              {err && <p className="px-2.5 py-1.5 text-[12.5px] text-danger">{err}</p>}
              {!people && !err && <div className="flex flex-col gap-1.5 p-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-5" />)}</div>}
              {people?.map((u) => (
                <MenuItem key={u.id} role="menuitemradio" checked={u.id === session.user.id} disabled={busy !== null} onClick={() => void pick(u)}
                  right={busy === u.id ? <Spinner size={13} className="text-muted" /> : undefined}>
                  <span className="flex items-baseline gap-1.5"><span>{plainName(u.displayName)}</span><span className="truncate text-[12px] text-muted">{ROLE_LABEL[u.role]}</span></span>
                </MenuItem>
              ))}
            </div>
          )}

        </MenuPanel>
      )}
      <button ref={pop.triggerRef} type="button" aria-haspopup="menu" aria-expanded={pop.open} onClick={pop.toggle} aria-label={compact ? `Account: ${plainName(session.user.displayName)}` : undefined}
        className={cx('flex items-center gap-2.5 rounded-lg text-left transition-colors hover:bg-hover', compact ? 'h-9 w-9 justify-center' : 'w-full px-2 py-1.5', pop.open && 'bg-hover')}>
        <Avatar name={session.user.displayName} size={compact ? 26 : 30} />
        {!compact && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-medium leading-tight">{plainName(session.user.displayName)}</span>
              <span className="block truncate text-[12px] leading-tight text-muted">{ROLE_LABEL[session.user.role]}</span>
            </span>
            <Icon name="chevronUpDown" size={14} className="text-faint" />
          </>
        )}
      </button>
    </div>
  );
}
