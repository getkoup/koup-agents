'use client';
import Link from 'next/link';
import { Suspense, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { timeline } from './timeline';
import type { AgentId, ChatTask, Conversation, Message, Uuid } from '@koup-agents/contracts';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { openStream, type StreamState } from '@/lib/sse';
import { useBoardEvents } from '@/lib/hooks';
import { dateTime } from '@/lib/format';
import { Icon, KoupMark } from '../icons';
import { useApp } from '../AppProvider';
import { Markdown } from '../Markdown';
import { Button, cx, ErrorState, IconButton, Input, MenuItem, MenuPanel, Modal, Notice, Skeleton, firstName, useNarrow, usePopover, useToast } from '../ui';
import { useConversationActions } from '../Shell';
import { Composer, MOTHER, usableAgent, type ComposerHandle } from './Composer';
import { agentChoice } from './agentChoice';
import { ActivityLine, WorkingMark } from './Activity';
import { applyEvent, emptyChat, settleReplay, type ChatState, type RunView } from './runs';
import { ChatTools, ChatPanel } from './ChatPanel';
import { accessLost, artifactLibrary, canPromote, pinChange, pinConfirmation, promotionTarget } from './artifactLibrary';
import { historicalUploads } from './workspaceModel';
import { useArtifactViews } from './useArtifactViews';
import { ArtifactPanel } from './ArtifactPanel';
import { uploadSummary } from './artifactProse';
import { artifactNavigation, artifactPanelState, closedArtifactHref, closeTab, noTabs, openTab, type Artifact } from './artifacts';
import { normalizeAlignedTables } from './alignedTables';
import { revisedAnswers, stageCoaching } from './coachingDraft';
import type { Panel } from './commands';
import { resolveTurn } from './turnScope';
import { useClientConfirmation } from './ClientConfirmation';
import { AnswerCoaching } from './AnswerCoaching';
import { useAgentLabels } from './useAgentLabels';
import { useMyWork } from './LiveWork';
import { chatScope, rememberConvAgent } from './convMeta';
import { ReportingRulesDialog } from '../settings/ReportingRulesEditor';
import { canManageReportingRules } from '../settings/reportingRules';
import { ChatWorkflowDialog } from '../settings/ChatWorkflowsEditor';
import { CalculationDialog } from '../settings/CalculationRulesEditor';
import { calculationRole } from '../settings/calculationRules';

type Action = { t: 'reset'; state: ChatState } | { t: 'event'; ev: Parameters<typeof applyEvent>[1]; seq: number } | { t: 'addMessages'; msgs: Message[] } | { t: 'removeMessage'; id: string } | { t: 'settle'; active: ReadonlySet<Uuid>; lastSeq: number };
function reducer(s: ChatState, a: Action): ChatState {
  switch (a.t) {
    case 'reset': return a.state;
    case 'event': return applyEvent(s, a.ev, a.seq);
    case 'addMessages': {
      // Real messages replace the optimistic one with the same content.
      let messages = s.messages;
      for (const m of a.msgs) {
        if (messages.some((x) => x.id === m.id)) continue;
        const tmp = m.role === 'user' ? messages.findIndex((x) => x.id.startsWith('tmp-') && x.content === m.content) : -1;
        messages = tmp >= 0 ? messages.map((x, i) => (i === tmp ? m : x)) : [...messages, m];
      }
      return messages === s.messages ? s : { ...s, messages: [...messages].sort((x, y) => x.createdAt.localeCompare(y.createdAt)) };
    }
    case 'removeMessage': return { ...s, messages: s.messages.filter((m) => m.id !== a.id) };
    case 'settle': return settleReplay(s, a.active, a.lastSeq);
  }
}

/** Carries the first exchange of a new chat across the route change, so it does not flash a skeleton. */
let handoff: { pendingArtifact?: string; owner: string; id: Uuid; conversation: Conversation; state: ChatState; waitingCard: Uuid | null; agentId: AgentId; clientId: Uuid | '' } | null = null;

const tmpMessage = (content: string, conversationId: string, userId: string): Message => ({
  id: `tmp-${Date.now()}`, conversationId, role: 'user', agentId: null, authorUserId: userId, runId: null, cardId: null, content, createdAt: new Date().toISOString(),
});

export function ChatView({ conversationId }: { conversationId?: Uuid }) {
  return <Suspense fallback={null}><ChatRoute conversationId={conversationId} /></Suspense>;
}

function ChatRoute({ conversationId }: { conversationId?: Uuid }) {
  const { session } = useApp();
  const params = useSearchParams();
  const target = conversationId ? null : params.get('agent');
  return <Chat key={[session.user.id, session.viewingAs?.id, conversationId, target].join('/')} conversationId={conversationId} target={target} />;
}

function Chat({ conversationId, target }: { conversationId?: Uuid; target: string | null }) {
  const { agents, clients: roster, refreshConversations, setConversations, killSwitch, session } = useApp();
  const scope = useMemo(() => chatScope(session, roster, conversationId), [session, roster, conversationId]);
  const { clients } = scope;
  const { personal, label } = useAgentLabels();
  const work = useMyWork();
  const [panel, selectPanel] = useState<Panel | 'artifacts' | 'board' | null>(null);
  const [navigation] = useState(artifactNavigation);
  const setPanel = useCallback((next: Parameters<typeof selectPanel>[0]) => {
    navigation.cancel();
    selectPanel(next);
  }, [navigation]);
  const [tabs, setTabs] = useState(noTabs);
  const artifactParam = useSearchParams().get('artifact');
  const openedParam = useRef<{param:string; group?:string} | null>(null);
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    window.addEventListener('popstate',navigation.historyChanged,true);
    return () => {
      window.removeEventListener('popstate',navigation.historyChanged,true);
      navigation.cancel();
    };
  },[navigation]);
  useLayoutEffect(() => {
    // Closing already cancelled older requests. Its delayed URL change must
    // leave a replacement tab or a newer, pending open alone.
    const ownClear = navigation.linkChanged(artifactParam,window.location.href);
    if (artifactParam) return;
    if (openedParam.current && !ownClear) {
      selectPanel(active => active === 'artifacts' || active === 'board' ? null : active);
      setExpanded(false);
    }
    openedParam.current = null;
  },[navigation,artifactParam]);
  const narrow = useNarrow(1080);
  const opener = useRef<HTMLButtonElement | null>(null);
  const artifactButton = useRef<HTMLButtonElement>(null);
  const [briefClient, setBriefClient] = useState<string>();
  const readOnly = !!session.viewingAs;
  const direct = agents.find(a => a.id === target && a.kind === 'ai' && a.accessGroup && usableAgent(a));
  const router = useRouter();
  const toast = useToast();
  const initial = !readOnly && handoff?.owner === session.user.id && handoff.id === conversationId ? handoff : null;
  const [chat, dispatch] = useReducer(reducer, initial?.state ?? emptyChat);
  const [conversation, setConversation] = useState<Conversation | null>(initial?.conversation ?? null);
  const [loading, setLoading] = useState(!!conversationId && !initial);
  const [loadError, setLoadError] = useState<unknown>(null);
  const {views,ready,saving,sync:syncArtifacts,invalidate:invalidateArtifacts,checkingTabs,recheckTabs,preview} = useArtifactViews(conversationId,artifactParam,setLoadError);
  const [pendingArtifact,setPendingArtifact] = useState(initial?.pendingArtifact);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [replaying, setReplaying] = useState(!!conversationId);
  const [streamState, setStreamState] = useState<StreamState>('connecting');
  const [selectedAgent, setAgentId] = useState<AgentId>(initial?.agentId ?? direct?.id ?? MOTHER);
  const pinned = conversation?.pinnedAgentId ?? null;
  const agentId = pinned ?? selectedAgent;
  const [selection, setSelection] = useState(() => scope.read(initial?.clientId));
  const clientId = scope.current(selection);
  const selectClient = useCallback((id: string, chatId?: string) => {
    setSelection(id);
    if (!scope.remember(id, chatId)) toast('neutral', 'Couldn’t save this choice in the tab. Check the client after reloading.');
  }, [scope, toast]);
  const [sendError, setSendError] = useState<string | null>(null);
  // The editor gets a copy. The composer retains its local draft, including any newer edits.
  const [ruleNote, setRuleNote] = useState<string | null>(null);
  const manageRules = canManageReportingRules(session);
  // Same rule for workflows: a copy for the editor, the composer keeps its draft.
  const [workflowNote, setWorkflowNote] = useState<string | null>(null);
  // Named calculations: the Owner manages, other active members propose. Never during View as.
  const calcRole = calculationRole(session);
  const [calcNote, setCalcNote] = useState<string | null>(null);
  const [chosen, setChosen] = useState(false);
  const chooseAgent = (id: AgentId) => {
    if (readOnly || loading || sending) return;
    const choice = agentChoice(pinned, id);
    if (choice.href !== undefined) { router.push(choice.href); return; }
    setAgentId(choice.agentId);
    setChosen(true);
    setSendError(null);
  };
  const unavailable = !!target && !direct && !chosen;
  const [sending, setSending] = useState(false);
  const [tasks, setTasks] = useState<ChatTask[]>([]);
  const [retrying, setRetrying] = useState<string | null>(null);
  const taskRequest = useRef(0);
  const syncTasks = useCallback(async () => {
    if (!conversationId) return;
    const request = ++taskRequest.current;
    try {
      const snapshot = await api.chatTasks(conversationId);
      if (request !== taskRequest.current) return;
      setTasks(snapshot.tasks);
      setWaitingCard(id => snapshot.tasks.some(t => t.cardId === id) ? null : id);
    } catch (error) {
      if (request === taskRequest.current && error instanceof ApiRequestError && [403,404].includes(error.status)) setLoadError(error);
      // A transport drop leaves the transcript intact. Resume refreshes the snapshot.
    }
  }, [conversationId]);
  const [waitingCard, setWaitingCard] = useState<Uuid | null>(initial?.waitingCard ?? null);
  useBoardEvents(ev => {
    if (ev.type === 'board.resumed') void syncArtifacts();
    if (ev.type === 'board.resumed' || (ev.type === 'card.updated' && ev.card.conversationId === conversationId)) void syncTasks();
    // A queued card can be cancelled while hidden, before it emits any run event.
    if (ev.type === 'board.resumed' && waitingCard) {
      const clear = () => setWaitingCard(id => id === waitingCard ? null : id);
      void api.card(waitingCard).then(({ card }) => { if (card.lane === 'done') clear(); }, error => {
        if (error instanceof ApiRequestError && (error.status === 403 || error.status === 404)) clear();
      });
    }
    if (ev.type === 'card.updated' && ev.card.lane === 'done') {
      setWaitingCard(id => id === ev.card.id ? null : id);
    }
  });
  const waiting = !!waitingCard && !tasks.some(t => t.cardId === waitingCard) && !chat.order.some(id => chat.runs[id].cardId === waitingCard);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const stick = useRef(true);
  const [showJump, setShowJump] = useState(false);

  // Load the conversation, then replay and follow its stream.
  useEffect(() => {
    if (!conversationId) return;
    const seeded = !readOnly && handoff?.owner === session.user.id && handoff.id === conversationId;
    handoff = null;
    let latest = 0;
    let closed = false, close: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    if (!seeded) { setLoading(true); dispatch({ t: 'reset', state: emptyChat }); }
    setLoadError(null);
    setReplaying(true);
    setStreamState('connecting');
    api.conversation(conversationId).then((r) => {
      if (closed) return;
      setConversation(r.conversation);
      void syncArtifacts();
      setTasks(r.tasks ?? []);
      // Replay rebuilds runs from seq 0; keep messages from the server.
      dispatch({ t: 'reset', state: { ...emptyChat, messages: r.messages } });
      setLoading(false);
      let settled = false;
      const active = new Set<Uuid>();
      if (r.activeRunId) active.add(r.activeRunId);
      for (const task of r.tasks ?? []) {
        if (task.status === 'running' && task.runId) active.add(task.runId);
      }
      const settle = () => {
        if (settled) return;
        settled = true;
        setReplaying(false);
        dispatch({ t: 'settle', active, lastSeq: r.lastSeq });
      };
      if (!r.lastSeq) settle();
      close = openStream(session, `/conversations/${conversationId}/stream`, {}, (ev, id) => {
        const seq = id ? Number(id) : Number.MAX_SAFE_INTEGER;
        if (id && seq <= latest) return;
        if (id) latest = seq;
        if (seq > r.lastSeq) settle();
        if (seq > r.lastSeq && ['run.started','message.created','run.completed','run.failed','route'].includes(ev.type)) void syncTasks();
        if (ev.type === 'run.started' || ev.type === 'message.created') {
          const cardId = ev.type === 'run.started' ? ev.cardId : ev.message.cardId;
          setWaitingCard(w => w === cardId ? null : w);
        }
        if (ev.type === 'run.started' && ev.agentId !== MOTHER && !readOnly) rememberConvAgent(conversationId, ev.agentId);
        if (seq > r.lastSeq && ev.type === 'message.created' && ev.message.role === 'assistant') void refreshConversations();
        if (seq > r.lastSeq && ev.type === 'run.completed') {
          if (ev.artifactSaved) void syncArtifacts();
          if (ev.artifactSaved === false) toast('danger','Answer kept in chat. A new artifact view could not be verified.');
        }
        dispatch({ t: 'event', ev, seq });
        if (seq === r.lastSeq) settle();
      }, (s) => { setStreamState(s); if (s === 'open' && !settled) { clearTimeout(timer); timer = setTimeout(settle, 5000); } }, () => {
        // A completed answer can predate the last received cursor when two
        // tabs post at once. Merge saved messages without clearing live text.
        void syncTasks();
        void syncArtifacts();
        void api.conversation(conversationId).then(snapshot => {
          if (!closed) dispatch({t:'addMessages',msgs:snapshot.messages});
        }).catch(() => { /* keep the existing transcript through a network drop */ });
      });
    }).catch((e) => { if (!closed) { setLoadError(e); setLoading(false); } });
    return () => { closed = true; close?.(); clearTimeout(timer); };
  }, [conversationId, refreshConversations, session, readOnly, loadAttempt, syncTasks, syncArtifacts, toast]);

  // Keep the reader's place when a table, queued message or new attempt changes height.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !el.firstElementChild) return;
    const follow = () => { if (stick.current) el.scrollTop = el.scrollHeight; };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(el.firstElementChild);
    observer.observe(el);
    return () => observer.disconnect();
  }, [conversationId, loading, loadError]);
  const onScroll = () => {
    const el = scroller.current; if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    stick.current = near; setShowJump(!near);
  };
  const jump = () => { const el = scroller.current; if (el) { el.scrollTo({ top: el.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); stick.current = true; setShowJump(false); } };

  const activeTasks = tasks.some(t => t.status === 'queued' || t.status === 'running');
  const items = useMemo(() => timeline(chat,tasks,replaying,retrying),[chat,tasks,replaying,retrying]);
  const revised = useMemo(() => revisedAnswers(chat.messages, tasks), [chat.messages, tasks]);
  const live = items.some(i => i.kind === 'run');
  const running = live || waiting || activeTasks || !!retrying;
  const disabledReason = readOnly ? 'View only. Return to your account to send messages.' : killSwitch?.enabled ? 'Sending is paused while the kill switch is on.' : null;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { if (!document.hidden) void syncTasks(); }, 10_000);
    return () => clearInterval(timer);
  }, [running, syncTasks]);

  const promote = useCallback(async (id: string, trigger: HTMLButtonElement | null, pin = false) => {
    if (readOnly || saving || !ready) return false;
    const saved = views.find(view => view.messageId === id);
    const change = saved ? (pin ? pinChange(saved,true) : undefined) : {messageId:id, pin:pin ? true as const : undefined};
    const result = await navigation.check(syncArtifacts(change));
    if (!result) return false;
    const current = result.views.find(view => view.messageId === id);
    if (!current || (pin && current.pinnedMessageId !== id)) {
      toast('danger','This saved view is no longer available.');
      return false;
    }
    opener.current = trigger;
    setTabs(previous => openTab(previous,id,result.views));
    setPanel('artifacts');
    setSendError(null);
    if (pin) toast('ok','Pinned in your private library');
    return true;
  },[readOnly,saving,ready,views,navigation,syncArtifacts,setPanel,toast]);

  const { confirm, dialog } = useClientConfirmation(session.user.id, !!disabledReason || !!loadError || loading);
  const send = useCallback(async (content: string, terminal = false, onPost?: () => void): Promise<boolean> => {
    if (disabledReason || sending || clientId === null) return false;
    setSendError(null);
    setSending(true);
    let artifactSourceId: string | undefined;
    let tmp: Message | undefined;
    try {
      const turn = await resolveTurn(content, { agentId, clients, clientId }, terminal, confirm);
      if (!turn) return false;
      const { action } = turn;
      if (action && 'promote' in action) {
        const id = promotionTarget(items,chat.runs,panel === 'artifacts' ? tabs.active : null);
        if (!id || !ready || replaying || running || saving || checkingTabs) {
          setSendError('Choose one completed reply. Use Save as artifact below it, or open the saved view and choose Pin.');
          return false;
        }
        return await promote(id,artifactButton.current,action.promote === 'pin');
      }
      if (action && 'artifact' in action) {
        content = action.content;
        if (action.artifact !== 'create') {
          if (panel !== 'artifacts' || !tabs.active || !views.some(v => v.messageId === tabs.active)) {
            setSendError('Open the saved artifact you want to update first.');
            return false;
          }
          artifactSourceId = tabs.active;
        }
      } else if (action) {
        if ('error' in action) { setSendError(action.error); return false; }
        if (turn.clientId !== clientId) selectClient(turn.clientId);
        if ('href' in action) {
          const suffix = action.coaching ? '&draft=' + stageCoaching(session.user.id, action.coaching) : '';
          router.push(action.href + suffix);
        }
        else { setBriefClient(action.client); setPanel(action.panel); }
        return true;
      }
      if (unavailable || !agents.some(a => a.id === agentId && a.kind === 'ai' && a.accessGroup && usableAgent(a))) {
        setSendError('Choose an available agent before sending.');
        return false;
      }
      onPost?.();
      tmp = tmpMessage(content, conversationId ?? 'new', session.user.id);
      if (conversationId) dispatch({ t: 'addMessages', msgs: [tmp] });
      stick.current = true;
      const fresh = !conversationId;
      const conv = fresh ? await api.createConversation(agentId === MOTHER ? {} : { pinnedAgentId: agentId }) : conversation;
      if (!conv) throw new Error('Wait for this conversation to finish loading.');
      const id = conv.id;
      const res = await api.sendMessage(id, {
        content, agentId, artifactSourceId, clientId: turn.clientId || undefined,
        repeatFromClientId: !fresh && !artifactSourceId && turn.clientId !== clientId ? clientId : undefined,
      });
      const nextClient = res.cardId ? turn.clientId : clientId;
      // The first send is the first time a new chat has a persistent ID.
      if (fresh || nextClient !== clientId) selectClient(nextClient, id);
      const msgs = 'assistantMessage' in res ? [res.userMessage, res.assistantMessage] : [res.userMessage];
      const pendingArtifact = action && res.cardId ? res.userMessage.id : undefined;
      if (fresh) {
        const state = reducer(emptyChat, { t: 'addMessages', msgs });
        handoff = { id, pendingArtifact, owner: session.user.id, conversation: conv, state, waitingCard: res.cardId, agentId, clientId: nextClient };
        setConversations((list) => [{ ...conv, title: content.slice(0, 60) }, ...list.filter((c) => c.id !== id)]);
        void refreshConversations();
        router.push('/c/' + id);
        return true;
      }
      if (pendingArtifact) setPendingArtifact(pendingArtifact);
      dispatch({ t: 'addMessages', msgs });
      if (res.cardId) setWaitingCard(res.cardId);
      void syncTasks();
      void refreshConversations();
      return true;
    } catch (e) {
      if (tmp) dispatch({ t: 'removeMessage', id: tmp.id });
      if (artifactSourceId && e instanceof ApiRequestError && accessLost(e.status)) {
        invalidateArtifacts();
        void syncArtifacts();
      }
      const msg = e instanceof ApiRequestError && e.status === 423 ? 'The kill switch is on, so nothing was sent.'
        : errorMessage(e);
      setSendError(msg);
      return false;
    } finally { setSending(false); }
  }, [items, chat.runs, ready, replaying, running, saving, checkingTabs, promote, disabledReason, sending, confirm, panel, tabs.active, views, syncArtifacts, invalidateArtifacts, setPanel, conversationId, syncTasks, conversation, agentId, clientId, selectClient, clients, agents, unavailable, router, toast, refreshConversations, setConversations, session.user.id]);

  const stop = useCallback(async () => {
    if (!conversationId || readOnly) return;
    try { await api.cancelConversation(conversationId); setWaitingCard(null); void syncTasks(); toast('neutral', 'Stopped'); } catch (e) { toast('danger', errorMessage(e)); }
  }, [conversationId, toast, readOnly, syncTasks]);

  const dismissLink = useCallback((closingGroup?: string) => {
    if (!conversationId || !artifactParam) return;
    const opened = openedParam.current?.param === artifactParam ? openedParam.current : {param:artifactParam};
    const href = closedArtifactHref(window.location.href,conversationId,opened,closingGroup);
    if (!href || !navigation.beginClear(new URL(href,window.location.href).href)) return;
    openedParam.current = opened;
    router.replace(href,{scroll:false});
  },[conversationId,router,artifactParam,navigation]);

  const close = useCallback(() => {
    if (panel === 'artifacts' || panel === 'board') dismissLink();
    setPanel(null);
    setExpanded(false);
  }, [setPanel,panel,dismissLink]);

  // A focused overlay gets first use of Escape.
  useEffect(() => {
    if (!panel && (!running || !conversationId || readOnly)) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role=dialog], [role=menu], [role=listbox]')) return;
      e.preventDefault();
      if ((panel === 'artifacts' || panel === 'board') && expanded && !narrow) setExpanded(false);
      else if (panel) close();
      else void stop();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [running, conversationId, stop, panel, readOnly, close, expanded, narrow]);

  const changeTask = async (task: ChatTask) => {
    if (!conversationId || readOnly || retrying || sending) return;
    setSendError(null);
    const retry = task.canRetry && task.runId && !disabledReason && !running;
    try {
      if (retry && task.runId) {
        setRetrying(task.cardId);
        stick.current = true;
        await api.retryQuestion(conversationId, task.cardId, task.runId);
        // A fast retry may already have its own run when the POST returns.
        // Only replace the failed snapshot that this button was attached to.
        setTasks(list => list.map(t => t.cardId === task.cardId && t.runId === task.runId && t.status === 'failed'
          ? { ...t, status: 'queued', canRetry: false } : t));
      } else if (task.canRemove) await api.unqueue(conversationId,task.cardId);
    } catch (error) {
      toast('danger',errorMessage(error));
    } finally { setRetrying(null); void syncTasks(); }
  };

  const runByMessage = useMemo(() => {
    const m = new Map<Uuid, RunView>();
    for (const id of chat.order) { const r = chat.runs[id]; if (r.messageId) m.set(r.messageId, r); }
    for (const msg of chat.messages) if (msg.runId && chat.runs[msg.runId] && !m.has(msg.id)) m.set(msg.id, chat.runs[msg.runId]);
    return m;
  }, [chat]);
  const questions = useMemo(() => new Map(chat.messages.filter(m => m.role === 'user' && m.authorUserId === session.user.id)
    .map(m => [m.id, m.content])), [chat.messages, session.user.id]);
  // Agents that Mother handed a question to in this conversation.
  const routedTo = useMemo(() => {
    const s = new Set<string>();
    for (const id of chat.order) for (const r of chat.runs[id].routes) s.add(r.cardId);
    return s;
  }, [chat]);

  const oldUploads = useMemo(() => historicalUploads(chat.messages,runByMessage),[chat.messages,runByMessage]);
  const {answers,sources,timeline:catalog,latest} = useMemo(() =>
    artifactLibrary(chat.messages,conversationId,runByMessage,views,ready && !replaying ? preview : null,oldUploads),
    [chat.messages,conversationId,runByMessage,views,ready,replaying,preview,oldUploads]);
  useEffect(() => {
    if (!pendingArtifact) return;
    const item = views.find(v => runByMessage.get(v.messageId)?.userMessageId === pendingArtifact && answers.has(v.messageId));
    if (!item) return;
    setPendingArtifact(undefined);
    opener.current = artifactButton.current;
    setTabs(previous => openTab(previous,item.messageId,answers));
    setPanel('artifacts');
  },[pendingArtifact,views,runByMessage,answers,setPanel]);
  useEffect(() => {
    if (!artifactParam || loading || replaying || !ready || checkingTabs || artifactParam === openedParam.current?.param) return;
    if (artifactParam === 'board' || (artifactParam === 'latest' && !latest)) {
      openedParam.current = {param:artifactParam};
      opener.current = artifactButton.current;
      setPanel('board');
      return;
    }
    const id = artifactParam === 'latest' ? latest?.message.id : artifactParam;
    if (!id || !answers.has(id)) return;
    openedParam.current = {param:artifactParam,group:answers.get(id)?.view?.artifactId ?? id};
    opener.current = artifactButton.current;
    setTabs(previous => openTab(previous, id, answers));
    setPanel('artifacts');
  }, [artifactParam, answers, latest, loading, replaying, ready, checkingTabs, setPanel]);
  const {tabs:currentTabs,board,visible,checking} = artifactPanelState(panel,tabs,checkingTabs,answers);
  const split = visible && !narrow && !expanded;
  useLayoutEffect(() => {
    // Reflowing a long answer can move the last message below the composer.
    if (stick.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [split, visible]);
  const toolPanel = panel === 'artifacts' || panel === 'board' ? null : panel;
  const openBoard = async () => {
    if (await navigation.check(syncArtifacts())) setPanel('board');
  };
  const openAnswer = async (id: string, trigger?: HTMLButtonElement) => {
    if (!answers.has(id)) return;
    const current = await navigation.check(syncArtifacts());
    if (!current || (current.previewId !== id && !current.views.some(v => v.messageId === id))) return;
    if (trigger) opener.current = trigger;
    setTabs(previous => openTab(previous, id, answers));
    setPanel('artifacts');
  };

  useLayoutEffect(() => {
    if (tabs !== currentTabs) setTabs(currentTabs);
    if (!visible && opener.current) {
      if (!panel && (document.activeElement === document.body || document.activeElement?.closest('[hidden]'))) {
        const trigger = opener.current.isConnected ? opener.current : artifactButton.current;
        trigger?.focus({ preventScroll: true });
      }
      opener.current = null;
    }
  }, [tabs, currentTabs, visible, panel]);

  const empty = !conversationId;

  if (loadError) {
    const refused = loadError instanceof ApiRequestError && (loadError.status === 403 || loadError.status === 404);
    return (
      <div className="flex h-full flex-col items-center justify-center px-6">
        <ErrorState error={refused ? new ApiRequestError(403, 'forbidden', 'This chat does not exist, or it belongs to someone else.') : loadError} onRetry={() => setLoadAttempt(n => n + 1)} />
        <Link href="/" className="text-[13.5px] underline decoration-line-strong underline-offset-4 hover:decoration-fg">Start a new chat</Link>
      </div>
    );
  }

  const composerEl = (
    <Composer ref={composer} draftKey={session.user.id + ':' + (conversationId ?? 'new:' + (direct?.id ?? MOTHER))} agents={agents} clients={clients} agentId={agentId} onAgent={chooseAgent} clientId={clientId} onClient={selectClient}
      pinned={!!pinned} onSend={send} onStop={() => void stop()} busy={sending} running={running} disabledReason={disabledReason} autoFocus
      placeholder={empty ? 'Ask ' + label(agentId) + ' anything, or type / for commands' : 'Reply or type / for commands'}
      onReportingRules={manageRules ? setRuleNote : undefined} onChatWorkflow={manageRules ? setWorkflowNote : undefined}
      onCalculation={calcRole ? setCalcNote : undefined} />
  );

  const lastAssistantId = [...chat.messages].reverse().find((m) => m.role === 'assistant')?.id;
  const selected = agents.find(a => a.id === agentId);
  const count = agents.filter(a => a.id !== MOTHER && a.kind === 'ai' && a.accessGroup && usableAgent(a)).length;
  const toggle = (next: Panel) => {
    setPanel(prev => prev === next ? null : next);
    if (next === 'brief') setBriefClient(clientId || undefined);
  };
  return (
    <div className="relative flex h-full min-h-0">
      {manageRules && <ReportingRulesDialog teaching={ruleNote} onClose={() => setRuleNote(null)} />}
      {manageRules && <ChatWorkflowDialog note={workflowNote} onClose={() => setWorkflowNote(null)} />}
      {calcRole && <CalculationDialog request={calcNote} role={calcRole} onClose={() => setCalcNote(null)} />}
      <div className="flex min-w-0 flex-1 flex-col" inert={visible && !split}>
        <ChatHeader conversation={conversation} streamState={conversationId ? streamState : 'open'} agent={label(agentId)}>
          <ChatTools work={work} panel={toolPanel} toggle={toggle} running={live}>
            {conversationId && ready && !readOnly && <button type="button" ref={artifactButton} aria-label="Artifacts" title="Artifacts" aria-expanded={visible}
              onClick={e => {
                if (board) { close(); return; }
                opener.current = e.currentTarget;
                void openBoard();
              }}
              className={cx('flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium', visible ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-hover hover:text-fg')}>
              <Icon name="layers" size={16} />
              <span className="hidden @lg:inline">Artifacts</span>
              {catalog.length > 0 && <span className="hidden rounded-md bg-sunken px-1.5 text-[11px] tabular-nums @lg:inline">{catalog.length}</span>}
            </button>}
          </ChatTools>
        </ChatHeader>
        {empty ? (
          <div className="scroll-y min-h-0 flex-1">
            <div className="mx-auto flex min-h-full w-full max-w-[710px] flex-col justify-center px-4 pb-[14vh] pt-10">
              {agentId === MOTHER ? (
                <>
                  <Greeting name={firstName(session.user.displayName)} />
                  <button type="button" onClick={() => toggle('agents')} className="mx-auto mb-7 flex max-w-full items-center gap-1.5 text-sm text-muted hover:text-fg">
                    <span className="truncate">{personal} · Your personal agent</span>
                    {count > 0 && <span className="shrink-0">· {count} specialist{count === 1 ? '' : 's'}</span>}<Icon name="chevron" size={14} />
                  </button>
                </>
              ) : (
                <>
                  <h1 className="mb-2 flex items-center justify-center gap-3 text-center font-display text-3xl sm:text-4xl"><Icon name="bot" size={27} className="shrink-0 text-accent" />{label(agentId)}</h1>
                  <p className="mx-auto mb-7 max-w-[460px] text-center text-sm text-muted">{selected?.description}</p>
                </>
              )}
              {unavailable && <Notice tone="warn" className="mb-3"
                action={<Button size="sm" onClick={() => chooseAgent(MOTHER)}>Use {personal}</Button>}>
                That specialist is unavailable. Choose another agent before sending.
              </Notice>}
              {sendError && <Notice tone="danger" className="mb-3">{sendError}</Notice>}
              {composerEl}
              {!disabledReason && !sending && clientId !== null && <Suggestions agentId={agentId} clientId={clientId} onPick={text => composer.current?.setText(text)} />}
            </div>
          </div>
        ) : (
          <>
            <div className="relative min-h-0 flex-1">
              <div ref={scroller} onScroll={onScroll} className="scroll-y h-full [overflow-anchor:none]" role="log" aria-live="polite" aria-label="Conversation">
                <div className="mx-auto flex w-full max-w-[804px] flex-col gap-7 px-4 pb-10 pt-6 sm:px-6">
                  {loading && (
                    <div className="flex flex-col gap-7" role="status" aria-label="Loading conversation">
                      <Skeleton className="ml-auto h-11 w-2/3 rounded-2xl" />
                      <div className="flex flex-col gap-2.5"><Skeleton className="h-3.5 w-32" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-5/6" /><Skeleton className="h-4 w-2/3" /></div>
                    </div>
                  )}
                  {items.map(item => {
                    if (item.kind === 'run') return <RunBlock key={item.run.runId} run={item.run} routed={routedTo.has(item.run.cardId)} />;
                    if (item.kind === 'task') {
                      const task = item.task;
                      return <TaskStatus key={task.cardId} task={task} busy={!!retrying || sending}
                        onChange={!readOnly && (task.canRemove || (task.canRetry && !disabledReason && !running)) ? () => void changeTask(task) : undefined} />;
                    }
                    const m = item.message;
                    const saved = answers.get(m.id)?.view ? answers.get(m.id) : undefined;
                    return <MessageBlock key={m.id} message={m} run={runByMessage.get(m.id)} routed={!!m.cardId && routedTo.has(m.cardId)}
                      selectedClient={clientId} question={questions.get(runByMessage.get(m.id)?.userMessageId ?? '')}
                      revised={revised.has(m.id)} showActions={m.id === lastAssistantId || revised.has(m.id)} artifact={saved} historicalUpload={oldUploads.has(m.id)}
                      minimized={visible} current={visible && !board && currentTabs.active === m.id}
                      onPromote={!saved && ready && !disabledReason && !saving && canPromote(m,runByMessage.get(m.id))
                        ? button => void promote(m.id,button) : undefined}
                      onOpen={saved ? button => openAnswer(m.id, button) : undefined} />;
                  })}
                  {waiting && !live && (
                    <p className="flex items-center gap-2 text-[13.5px] text-muted" role="status"><WorkingMark /><span>Waiting for an agent to pick this up…</span></p>
                  )}
                </div>
              </div>
              {showJump && (
                <button onClick={jump} aria-label="Jump to latest" className="fade-up absolute bottom-3 left-1/2 inline-flex h-8 w-8 -translate-x-1/2 items-center justify-center rounded-full border border-line-strong bg-surface text-muted shadow-pop hover:text-fg">
                  <Icon name="arrowDown" size={15} />
                </button>
              )}
            </div>
            <div className="mx-auto w-full max-w-[804px] px-3 pb-3 sm:px-6 sm:pb-4">
              {sendError && <Notice tone="danger" className="mb-2">{sendError}</Notice>}
              {!loading && clientId === null && <Notice tone="warn" className="mb-2">Couldn’t restore the client. Choose a client or All my clients before sending.</Notice>}
              {!loading && composerEl}
              <p className="mt-2 hidden text-center text-[11.5px] text-faint sm:block">Agents read masked data. Changes they propose are simulated and may need a person to approve.</p>
            </div>
          </>
        )}
      </div>
      <ArtifactPanel board={board} checking={checking} timeline={catalog} onBoard={openBoard}
        actions={disabledReason ? undefined : {
          busy:saving || sending, error:sendError,
          promote, pin:async (view,pinned) => {
            const result = await syncArtifacts(pinChange(view,pinned));
            const confirmation = pinConfirmation(view,pinned,result?.views);
            if (confirmation) toast('ok',confirmation);
          },
          update:async content => {
            if (!await send(content)) return false;
            if (narrow || expanded) close();
            toast('neutral','Requested a new view in chat');
            return true;
          },
        }}
        runs={sources} answers={answers} tabs={currentTabs} visible={visible} narrow={narrow} expanded={expanded}
        onExpand={() => setExpanded(value => !value)} onOpen={openAnswer} onClose={close}
        onRemove={id => {
          navigation.cancel();
          dismissLink(answers.get(id)?.view?.artifactId ?? id);
          setTabs(previous => closeTab(previous,id));
          recheckTabs();
        }} />
      {dialog}
      <ChatPanel narrow={narrow} panel={toolPanel} work={work} chat={chat} conversationId={conversationId} client={briefClient}
        pinned={pinned} busy={sending || loading} close={close} onAgent={id => { chooseAgent(id); composer.current?.focus(); }} />
    </div>
  );
}

function ChatHeader({ conversation, streamState, agent, children }: { conversation: Conversation | null; streamState: StreamState; agent: string; children: ReactNode }) {
  const { session } = useApp();
  const writable = !!conversation && !session.viewingAs;
  const [showDisconnect, setShowDisconnect] = useState(false);
  useEffect(() => {
    if (streamState === 'open') { setShowDisconnect(false); return; }
    const delay = setTimeout(() => setShowDisconnect(true), 1600);
    return () => clearTimeout(delay);
  }, [streamState]);
  const pop = usePopover<HTMLDivElement>();
  const { rename, archive } = useConversationActions();
  const [renaming, setRenaming] = useState(false);
  const [title, setTitle] = useState('');
  return (
    <header className="@container flex h-12 shrink-0 items-center gap-2 px-3 sm:px-4">
      <div className="relative min-w-0">
        <button ref={pop.triggerRef} type="button" disabled={!writable} onClick={pop.toggle} aria-haspopup="menu" aria-expanded={pop.open}
          className="flex min-w-0 max-w-full items-center gap-1 rounded-lg px-2 py-1 text-[14px] text-fg hover:bg-hover disabled:hover:bg-transparent md:max-w-[480px]">
          <span className="truncate">{conversation?.title ?? agent}</span>{writable && <Icon name="chevronDown" size={13} className="shrink-0 text-faint" />}
        </button>
        {pop.open && conversation && (
          <MenuPanel panelRef={pop.ref} label="Chat options" className="absolute left-0 top-[calc(100%+4px)] w-48">
            <MenuItem icon="edit" autoFocus onClick={() => { pop.close(); setTitle(conversation.title); setRenaming(true); }}>Rename</MenuItem>
            <MenuItem icon="archive" onClick={() => { pop.close(); void archive(conversation); }}>Archive</MenuItem>
          </MenuPanel>
        )}
      </div>
      {streamState !== 'open' && (showDisconnect || streamState === 'closed') && (
        <span className={cx('hidden md:inline-flex items-center gap-1.5 text-[12.5px]', streamState === 'closed' ? 'text-danger' : 'text-muted')} role="status">
          <span className={cx('h-1.5 w-1.5 rounded-full', streamState === 'closed' ? 'bg-danger' : 'pulse bg-warn')} />
          {streamState === 'closed' ? 'Live updates lost. Reload to reconnect.' : streamState === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
        </span>
      )}
      {children}
      {writable && (
        <Modal open={renaming} onClose={() => setRenaming(false)} title="Rename chat"
          footer={<><Button onClick={() => setRenaming(false)}>Cancel</Button><Button variant="primary" onClick={() => { setRenaming(false); void rename(conversation, title); }}>Save</Button></>}>
          <Input data-autofocus aria-label="Chat title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { setRenaming(false); void rename(conversation, title); } }} />
        </Modal>
      )}
    </header>
  );
}

function Greeting({ name }: { name: string }) {
  const [part, setPart] = useState<string | null>(null);
  useEffect(() => { const h = new Date().getHours(); setPart(h < 5 ? 'evening' : h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'); }, []);
  return (
    <h1 className="mb-2 flex items-center justify-center gap-3 text-center font-display text-[30px] leading-tight text-fg sm:text-[40px]">
      <KoupMark size={30} className="shrink-0 text-accent" />
      <span className={cx('transition-opacity', part ? 'opacity-100' : 'opacity-0')}>Good {part ?? 'day'}, {name}</span>
    </h1>
  );
}

/** Suggestions built from what this person can actually ask: their agents and their clients. */
function Suggestions({ onPick, agentId, clientId }: { onPick: (text: string) => void; agentId: AgentId; clientId: string }) {
  const { agents, clients: roster, session } = useApp();
  const items = useMemo(() => {
    const clients = roster.filter(c => session.clientIds.includes(c.id) && (!clientId || c.id === clientId));
    const can = (id: string, lvl = 1) => { const a = agents.find((x) => x.id === id); return (agentId === MOTHER || agentId === id) && !!a && usableAgent(a) && a.myLevel >= lvl; };
    const c = (i: number) => clients[i % Math.max(clients.length, 1)]?.name;
    const out: { icon: string; label: string; text: string }[] = [];
    if (clients.length && can('account_analyst')) out.push({ icon: 'chart', label: 'Check a client', text: `How is ${c(0)} doing this week?` });
    if (clients.length && can('meta_manager', 2)) out.push({ icon: 'bot', label: 'Tune ads', text: `Which ads should we pause for ${c(1)}?` });
    else if (clients.length && can('meta_manager')) out.push({ icon: 'bot', label: 'Ad pacing', text: `How are the Meta ads pacing for ${c(1)}?` });
    if (clients.length && can('sales_manager')) out.push({ icon: 'calendar', label: 'Follow-ups', text: `Which leads for ${c(2)} are stuck without a follow-up?` });
    if (clients.length && can('creative_head')) out.push({ icon: 'brush', label: 'Creative', text: `Suggest three new creative angles for ${c(3)}.` });
    if (clients.length && can('client_liaison', 2)) out.push({ icon: 'group', label: 'Client update', text: `Draft an update for the ${c(0)} client group.` });
    if (clients.length) out.splice(1, 0, { icon: 'calendar', label: 'Schedule brief', text: '/schedule "' + c(0) + '" --time 09:00' });
    out.push({ icon: 'board', label: 'Task board', text: 'What is on the task board right now?' });
    return out.slice(0, 4);
  }, [agents, roster, session.clientIds, agentId, clientId]);
  return (
    <div className="mt-4 flex flex-wrap justify-center gap-2">
      {items.map((s) => (
        <button key={s.text} type="button" onClick={() => onPick(s.text)} title={s.text}
          className="inline-flex h-9 items-center gap-2 rounded-xl border border-line bg-bg px-3 text-[13.5px] text-muted transition-colors hover:border-line-strong hover:bg-surface hover:text-fg">
          <Icon name={s.icon} size={15} className="text-faint" />{s.label}
        </button>
      ))}
    </div>
  );
}

function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton size="sm" label={copied ? 'Copied' : 'Copy'} onClick={() => { void navigator.clipboard?.writeText(normalizeAlignedTables(text)).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); }}>
      <Icon name={copied ? 'check' : 'copy'} size={14} />
    </IconButton>
  );
}

function AnswerHeader({ agentId, routed, title }: { agentId: string | null; routed: boolean; title?: string }) {
  const { label, personal } = useAgentLabels();
  return (
    <p className="mb-2 text-[13px] text-muted" title={title}>
      <span className="font-medium text-fg/80">{label(agentId)}</span>{routed && <span className="text-faint"> · routed by {personal}</span>}
    </p>
  );
}

function isHandoff(message: Message, run?: RunView) {
  return (message.agentId ?? run?.agentId) === MOTHER && !!run?.routes.length;
}

function MessageBlock({ message, run, routed, showActions, onOpen, onPromote, artifact, historicalUpload, minimized, current, selectedClient, question, revised }: {
  message: Message; run?: RunView; routed: boolean; showActions: boolean; artifact?: Artifact;
  selectedClient: string | null; question?: string; revised: boolean;
  historicalUpload: boolean;
  onPromote?: (button: HTMLButtonElement) => void;
  minimized: boolean; current: boolean; onOpen?: (button: HTMLButtonElement) => void;
}) {
  const { session } = useApp();
  const { label, personal } = useAgentLabels();
  if (message.role === 'user') {
    return (
      <div className="flex justify-end" data-role="user">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[18px] bg-bubble px-4 py-2.5 text-[15px] leading-relaxed" title={dateTime(message.createdAt)}>{message.content}</div>
      </div>
    );
  }
  if (message.role === 'system') return <p className="text-center text-[12.5px] text-faint">{message.content}</p>;
  // An assistant message with no run and no card is a refusal from the front door.
  if (!message.runId && !message.cardId) return <Refusal text={message.content} />;
  const aid = message.agentId ?? run?.agentId ?? null;
  // Mother handing the question on: a quiet line, not a full answer.
  if (run && isHandoff(message, run)) {
    return (
      <div data-role="route">
        <ActivityLine run={run} doneLabel={`${personal} asked ${label(run.routes[run.routes.length - 1].toAgentId)}`} extra={message.content} />
      </div>
    );
  }
  const text = historicalUpload ? uploadSummary : message.content;
  const kind = historicalUpload ? 'upload tracker' : artifact?.kind === 'Code' ? 'code'
    : artifact?.kind === 'Report' ? 'report' : 'document';
  return (
    <div className="group min-w-0" data-role="assistant">
      <AnswerHeader agentId={aid} routed={routed} title={dateTime(message.createdAt)} />
      <Markdown text={text} artifact={!artifact ? undefined : minimized ? 'minimized' : 'inline'} />
      <div className="-ml-1.5 mt-1.5 flex flex-wrap items-center gap-0.5">
        {onOpen && artifact && <button type="button" onClick={e => onOpen(e.currentTarget)}
          aria-current={current || undefined} title={historicalUpload ? 'Upload tracker' : artifact.title}
          className={cx('inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium',
            current ? 'border-transparent bg-accent-soft text-accent' : 'border-line text-muted hover:border-line-strong hover:bg-hover hover:text-fg')}>
          <Icon name="sidebar" className="rotate-180" size={14} />
          {current ? 'Viewing ' : 'Open '}{kind}
        </button>}
        <div className={cx('flex flex-wrap items-center gap-0.5 transition-opacity', !showActions && 'sm:opacity-0 sm:focus-within:opacity-100 sm:group-hover:opacity-100')}>
          {onPromote && <button type="button" onClick={e => onPromote(e.currentTarget)}
            className="rounded-md px-2 py-1 text-xs text-muted hover:bg-hover hover:text-fg">Save as artifact</button>}
          <Copy text={text} />
          {!session.viewingAs && selectedClient !== null && <AnswerCoaching message={message} preview={text} selectedClient={selectedClient} question={question} revised={revised} />}
        </div>
      </div>
    </div>
  );
}

function TaskStatus({ task, onChange, busy }: { task: ChatTask; onChange?: () => void; busy: boolean }) {
  const { label } = useAgentLabels();
  const failed = task.status === 'failed';
  const text = failed ? 'Couldn’t finish this answer. See Activity for details.'
    : task.status === 'cancelled' ? (task.attempts ? 'Stopped' : 'Removed from queue')
    : task.retryAt && Date.parse(task.retryAt) > Date.now() ? 'Retry scheduled for ' + new Date(task.retryAt).toLocaleTimeString()
    : task.status === 'queued' ? (task.attempts ? 'Retry queued' : 'Queued')
    : task.attempts > 1 ? 'Retrying…' : 'Starting…';
  return <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted" role="status">
    {failed ? <Icon name="alert" size={14} className="text-warn" /> : task.status !== 'cancelled' && <WorkingMark />}
    <span>{label(task.agentId)} · {text}</span>
    {onChange && <Button size="sm" disabled={busy} onClick={onChange}>{failed ? 'Retry' : 'Remove'}</Button>}
  </div>;
}

function RunBlock({ run, routed }: { run: RunView; routed: boolean }) {
  const { label, personal } = useAgentLabels();
  const live = run.status === 'running';
  if (run.agentId === MOTHER && run.routes.length > 0 && !run.text.trim()) {
    return <div data-role="route"><ActivityLine run={run} doneLabel={`${personal} asked ${label(run.routes[run.routes.length - 1].toAgentId)}`} /></div>;
  }
  return (
    <div data-role="assistant-live">
      <AnswerHeader agentId={run.agentId} routed={routed}  />
      <div className={cx(run.text && 'mb-2.5')}><ActivityLine run={run} /></div>
      {run.text && <div className={cx(live && 'caret')}><Markdown text={run.text} live={live} /></div>}
    </div>
  );
}

function Refusal({ text }: { text: string }) {
  return (
    <div data-role="refusal" className="flex items-start gap-3 rounded-2xl border border-line bg-sunken/50 px-4 py-3.5">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-lock-soft text-lock"><Icon name="lock" size={14} /></span>
      <div className="min-w-0 flex-1 text-[14.5px] leading-relaxed">
        <p className="text-[13px] font-medium text-muted">Not available to you</p>
        <div className="mt-0.5 text-fg"><Markdown text={text} /></div>
        <Link href="/settings/people" className="mt-2 inline-flex items-center gap-1 text-[13px] text-muted underline decoration-line-strong underline-offset-4 hover:text-fg">See what you can access</Link>
      </div>
    </div>
  );
}
