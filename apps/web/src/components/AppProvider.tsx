'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { Agent, AgentId, Client, Conversation, Health, KillSwitch, Persona, SessionInfo, Settings, User } from '@koup-agents/contracts';
import { api, request, ApiRequestError, isAuthError } from '@/lib/api';
import { openStream } from '@/lib/sse';
import { publishBoardEvent } from '@/lib/hooks';
import { Button, ErrorState, Skeleton } from './ui';
import { IdentityChooser } from './Identity';
import { KoupMark } from './icons';

interface AppState {
  session: SessionInfo;
  setPersona: (persona: Persona) => void;
  agents: Agent[];
  clients: Client[];
  settings: Settings | null;
  health: Health | null;
  conversations: Conversation[];
  conversationsLoaded: boolean;
  pendingApprovals: number;
  /** Pending learning proposals this person may decide (board stream 'learning.pending'). */
  pendingLearning: number;
  killSwitch: KillSwitch | null;
  /** Board stream connection state. */
  live: boolean;
  mock: boolean;
  isAdmin: boolean;
  agentById: (id: string | null | undefined) => Agent | undefined;
  clientById: (id: string | null | undefined) => Client | undefined;
  refreshConversations: () => Promise<void>;
  setConversations: (u: (prev: Conversation[]) => Conversation[]) => void;
  refreshAgents: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  setSettings: (s: Settings) => void;
  refreshApprovals: () => Promise<void>;
  setKillSwitch: (k: KillSwitch) => void;
  switchUser: (userId: string) => Promise<void>;
  signInUsers: () => Promise<User[]>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<AppState | null>(null);
export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

// Tabs share the session cookie. Send only a change notification, never identity or chat data.
const SESSION_CHANGE = 'ka_session_change';
export function notifySessionChange() {
  try { localStorage.setItem(SESSION_CHANGE, String(Date.now())); } catch { /* Storage may be disabled. */ }
}

export function AppProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [needsIdentity, setNeedsIdentity] = useState(false);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [settings, setSettingsState] = useState<Settings | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [conversations, setConversationsState] = useState<Conversation[]>([]);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [pendingLearning, setPendingLearning] = useState(0);
  const [killSwitch, setKillSwitch] = useState<KillSwitch | null>(null);
  const [live, setLive] = useState(false);
  const [bootError, setBootError] = useState<unknown>(null);
  const [users, setUsers] = useState<User[] | null>(null);

  const refreshConversations = useCallback(async () => {
    try { setConversationsState((await api.conversations({ limit: 100 })).conversations); } catch (e) { if (isAuthError(e)) setNeedsIdentity(true); }
    setConversationsLoaded(true);
  }, []);
  const refreshAgents = useCallback(async () => { try { setAgents((await api.agents()).agents); } catch { /* keep previous */ } }, []);
  const setSettings = useCallback((s: Settings) => { setSettingsState(s); setKillSwitch(s.killSwitch); }, []);
  const refreshSettings = useCallback(async () => { try { setSettings(await api.settings()); } catch { /* keep previous */ } }, [setSettings]);
  const refreshApprovals = useCallback(async () => {
    try { setPendingApprovals((await api.approvals({ status: 'pending' })).approvals.length); } catch { /* ignore */ }
  }, []);

  const loadAll = useCallback(async (s: SessionInfo) => {
    if (s.viewingAs) {
      setConversationsState([]); setPendingApprovals(0); setUsers(null);
      setAgents([]); setClients([]); setSettingsState(null); setHealth(null); setKillSwitch(null);
      setSession(s); setNeedsIdentity(false);
      return;
    }
    const [a, c, st] = await Promise.all([api.agents(), api.clients(), api.settings()]);
    setAgents(a.agents); setClients(c.clients); setSettings(st); setHealth(null);
    setSession(s); setNeedsIdentity(false);
    void refreshConversations();
    void refreshApprovals();
  }, [refreshConversations, refreshApprovals, setSettings]);

  const boot = useCallback(async () => {
    setBootError(null);
    try {
      await loadAll(await api.session());
    } catch (e) {
      if (isAuthError(e)) { setSession(null); setNeedsIdentity(true); return; }
      setBootError(e);
    }
  }, [loadAll]);
  useEffect(() => { void boot(); }, [boot]);

  useEffect(() => {
    const reset = () => { setSession(null); window.location.reload(); };
    const changed = (e: StorageEvent) => { if (e.key === SESSION_CHANGE) reset(); };
    const restored = (e: PageTransitionEvent) => { if (e.persisted) reset(); };
    window.addEventListener('storage', changed);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener('pageshow', restored);
    };
  }, []);

  // A cold Hermes version probe can take seconds. Chat never needs to wait for it.
  useEffect(() => {
    if (!session || session.viewingAs) return;
    let current = true;
    void api.health().then(h => { if (current) setHealth(h); }).catch(() => {});
    return () => { current = false; };
  }, [session]);

  // One shared board stream: cards, approvals, kill switch.
  useEffect(() => {
    if (!session || session.viewingAs) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const close = openStream(session, '/board/stream', {}, (ev) => {
      if (ev.type === 'kill_switch') setKillSwitch(ev.killSwitch);
      if (ev.type === 'approval.updated') void refreshApprovals();
      if (ev.type === 'learning.pending') setPendingLearning(ev.pending);
      if (ev.type === 'card.updated') { clearTimeout(t); t = setTimeout(() => void refreshAgents(), 1500); }
      publishBoardEvent(ev);
    }, (st) => setLive(st === 'open'), () => {
      void refreshApprovals();
      void refreshAgents();
      void refreshConversations();
      publishBoardEvent({ type: 'board.resumed' });
    });
    return () => { close(); clearTimeout(t); };
  }, [session, refreshApprovals, refreshAgents, refreshConversations]);

  const switchUser = useCallback(async (id: string) => {
    await request('POST', '/view-as', { body: { userId: id } });
    notifySessionChange();
    window.location.replace('/');
  }, []);
  const signOut = useCallback(async () => {
    try { await api.signOut(); notifySessionChange(); } catch { /* ignore */ }
    setUsers(null); setSession(null); setConversationsState([]); setConversationsLoaded(false); setNeedsIdentity(true);
    router.replace('/');
  }, [router]);
  const signInUsers = useCallback(async () => {
    if (users) return users;
    const u = (await api.signInUsers()).users;
    setUsers(u);
    return u;
  }, [users]);

  const value = useMemo<AppState | null>(() => session && ({
    session, agents, clients, settings, health, conversations, conversationsLoaded, pendingApprovals, pendingLearning, killSwitch, live,
    setPersona: (persona) => setSession((current) => current === session && !current.viewingAs ? { ...current, persona } : current),
    mock: health?.hermes.bin === 'mock',
    isAdmin: session.user.canAdmin,
    agentById: (id) => agents.find((a) => a.id === id),
    clientById: (id) => clients.find((c) => c.id === id),
    refreshConversations, setConversations: setConversationsState, refreshAgents, refreshSettings, setSettings, refreshApprovals, setKillSwitch,
    switchUser, signInUsers, signOut,
  }), [session, agents, clients, settings, health, conversations, conversationsLoaded, pendingApprovals, pendingLearning, killSwitch, live, refreshConversations, refreshAgents, refreshSettings, setSettings, refreshApprovals, switchUser, signInUsers, signOut]);

  if (needsIdentity) return <IdentityChooser onChosen={() => { notifySessionChange(); return boot(); }} />;
  if (bootError) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center bg-bg">
        <ErrorState error={bootError} />
        {!(bootError instanceof ApiRequestError && bootError.code === 'network') && (
          <Button variant="ghost" size="sm" onClick={() => setNeedsIdentity(true)}>Choose who you are</Button>
        )}
        <Button size="sm" className="mt-2" onClick={() => void boot()}>Try again</Button>
      </div>
    );
  }
  if (!value) return <BootSkeleton />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Same geometry as the shell, so nothing jumps when data arrives. */
function BootSkeleton() {
  return (
    <div className="flex h-dvh bg-bg" role="status" aria-label="Loading">
      <aside className="hidden w-[260px] shrink-0 flex-col gap-2 border-r border-line bg-side px-3 py-3 md:flex">
        <div className="flex h-9 items-center gap-2 px-2"><KoupMark size={18} className="text-accent" /><Skeleton className="h-3.5 w-24" /></div>
        <Skeleton className="mt-2 h-9 w-full rounded-lg" />
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-7 w-3/4" />)}
      </aside>
      <main className="flex flex-1 flex-col items-center justify-center gap-4 px-6">
        <Skeleton className="h-9 w-72 max-w-full" />
        <Skeleton className="h-28 w-full max-w-[720px] rounded-2xl" />
      </main>
    </div>
  );
}

export type { AgentId };
