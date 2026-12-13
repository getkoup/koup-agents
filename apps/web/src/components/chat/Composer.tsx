'use client';
import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { Agent, AgentId, Client, Uuid } from '@koup-agents/contracts';
import { GROUP_LABEL } from '@/lib/format';
import { useAgentLabels } from './useAgentLabels';
import { COMMANDS } from './commands';
import { searchClients } from './clientMatches';
import { PickerMenu } from './PickerMenu';
import { Icon } from '../icons';
import { cx, MenuLabel, MenuSeparator, Portal, Spinner, usePlacementSpace, usePopover } from '../ui';
import { FOCUS_COMPOSER, pendingDraft, readDraft, submitDraft, writeDraft } from './convMeta';

export const MOTHER = 'mother' as AgentId;

export function lockReason(a: Agent): string {
  if (!a.enabled) return 'Disabled by the Owner.';
  const g = a.accessGroup ? GROUP_LABEL[a.accessGroup] : 'this agent';
  return `You have no access to ${g}. Ask your workspace Owner for access.`;
}
export const usableAgent = (a: Agent) => a.myLevel >= 1 && a.enabled;

function Pill({ children, open, ...rest }: React.ComponentProps<'button'> & { open?: boolean }) {
  return (
    <button type="button" {...rest}
      className={cx('inline-flex h-8 w-full min-w-0 max-w-[220px] items-center gap-1.5 rounded-lg px-1.5 text-[12.5px] sm:px-2.5 sm:text-[13px] text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-50 disabled:hover:bg-transparent', open && 'bg-hover text-fg', rest.className)}>
      {children}
    </button>
  );
}

export function AgentPicker({ agents, value, onChange, disabled, pinned }: { agents: Agent[]; value: AgentId; onChange: (id: AgentId) => void; disabled?: boolean; pinned: boolean }) {
  const pop = usePopover<HTMLDivElement>();
  const { personal, label } = useAgentLabels();
  const ai = useMemo(() => agents.filter((a) => a.kind === 'ai' && a.accessGroup && a.id !== MOTHER), [agents]);
  const usable = ai.filter(usableAgent);
  const locked = ai.filter((a) => !usableAgent(a));
  const title = label(value);
  const pick = (id: AgentId) => { onChange(id); pop.close(); pop.triggerRef.current?.focus(); };

  return (
    <div className="min-w-0">
      <Pill ref={pop.triggerRef} disabled={disabled} aria-haspopup="listbox" aria-expanded={pop.open} onClick={pop.toggle} open={pop.open}
        title={title} aria-label={pinned ? 'Pinned to ' + title + '. Start a new chat with another agent' : 'Agent: ' + title}>
        <Icon name={pinned ? 'lock' : value === MOTHER ? 'sparkle' : 'bot'} size={14} className="shrink-0" />
        <span className="truncate">{title}</span>
        <Icon name="chevronDown" size={12} className="shrink-0 text-faint" />
      </Pill>
      {pop.open && (
        <Portal><PickerMenu pop={pop} kind="agent">
          {pinned && <MenuLabel>Pinned to {title}. Choosing another agent starts a new chat. Your draft stays here.</MenuLabel>}
          <div role="listbox" aria-label="Agent">
            <AgentOption selected={value === MOTHER} onPick={() => pick(MOTHER)} title={personal} hint="Your personal agent coordinates the specialists you can use." icon="sparkle"
              level={pinned && value !== MOTHER ? 'New chat' : undefined} />
            {usable.length > 0 && <><MenuSeparator /><MenuLabel>Ask an agent directly</MenuLabel></>}
            {usable.map((a) => (
              <AgentOption key={a.id} selected={a.id === value} onPick={() => pick(a.id)} title={a.name} hint={a.description}
                level={(pinned && a.id !== value ? 'New chat · ' : '') + (a.myLevel === 2 ? 'Ask + assign' : 'Ask only')} />
            ))}
            {locked.length > 0 && <><MenuSeparator /><MenuLabel>Not available to you</MenuLabel></>}
            {locked.map((a) => (
              <div key={a.id} role="option" aria-selected={false} aria-disabled="true" className="flex cursor-not-allowed items-start gap-2.5 rounded-lg px-2.5 py-2" title={lockReason(a)}>
                <Icon name="lock" size={14} className="mt-[3px] shrink-0 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] text-muted">{a.name}</span>
                  <span className="block text-[12px] leading-snug text-faint">{lockReason(a)}</span>
                </span>
              </div>
            ))}
          </div>
        </PickerMenu></Portal>
      )}
    </div>
  );
}

function AgentOption({ selected, onPick, title, hint, level, icon }: { selected: boolean; onPick: () => void; title: string; hint: string; level?: string; icon?: string }) {
  return (
    <button type="button" role="option" aria-selected={selected} onClick={onPick}
      className={cx('flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none hover:bg-hover focus-visible:bg-hover', selected && 'bg-hover/70')}>
      <Icon name={icon ?? 'bot'} size={14} className="mt-[3px] shrink-0 text-muted" />
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2"><span className="min-w-0 break-words text-[13.5px] text-fg">{title}</span>{level && <span className="text-[11.5px] text-faint">{level}</span>}</span>
        <span className="line-clamp-2 block text-[12px] leading-snug text-muted">{hint}</span>
      </span>
      {selected && <Icon name="check" size={14} className="mt-[3px] shrink-0" />}
    </button>
  );
}

export function ClientPicker({ clients, value, onChange, disabled }: { clients: Client[]; value: Uuid | null; onChange: (id: Uuid | '') => void; disabled?: boolean }) {
  const pop = usePopover<HTMLDivElement>();
  const [q, setQ] = useState('');
  useEffect(() => { if (!pop.open) setQ(''); }, [pop.open]);
  const current = clients.find((c) => c.id === value);
  const { list, unique } = useMemo(() => searchClients(clients, q), [clients, q]);
  const title = current && clients.some(c => c.id !== value && c.name.toLowerCase() === current.name.toLowerCase())
    ? '#' + current.ordinal + ' · ' + current.name : current?.name ?? (value === '' ? 'All my clients' : 'Choose scope');
  const pick = (id: Uuid | '') => { onChange(id); pop.close(); pop.triggerRef.current?.focus(); };
  return (
    <div className="min-w-0">
      <Pill ref={pop.triggerRef} disabled={disabled} aria-haspopup="listbox" aria-expanded={pop.open} onClick={pop.toggle} open={pop.open} title={title} aria-label={`Client scope: ${value === '' ? 'all my clients' : title}`}>
        <Icon name="users" size={14} className="shrink-0" />
        <span className="truncate">{title}</span>
        <Icon name="chevronDown" size={12} className="shrink-0 text-faint" />
      </Pill>
      {pop.open && (
        <Portal><PickerMenu pop={pop} kind="client">
          {clients.length > 8 && (
            <div className="flex shrink-0 items-center gap-2 border-b border-line px-2.5 pb-1.5 pt-1">
              <Icon name="search" size={14} className="text-faint" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a client" aria-label="Find a client"
                onKeyDown={e => {
                  if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  if (unique) pick(unique.id);
                  else pop.ref.current?.querySelector<HTMLElement>('[role=option]')?.focus();
                }}
                className="h-8 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-faint sm:text-[13.5px]" />
            </div>
          )}
          <div role="listbox" aria-label="Client" className="scroll-y min-h-0 pt-1">
            {!q && <ClientOption selected={value === ''} onPick={() => pick('')} label="All my clients" hint={`${clients.length} client${clients.length === 1 ? '' : 's'} you can see`} />}
            {list.map((c) => <ClientOption key={c.id} selected={c.id === value} onPick={() => pick(c.id)} label={c.name} ordinal={c.ordinal} />)}
            {list.length === 0 && <p className="px-2.5 py-3 text-[13px] text-muted">No client matches “{q}”.</p>}
          </div>
        </PickerMenu></Portal>
      )}
    </div>
  );
}
function ClientOption({ selected, onPick, label, hint, ordinal }: { selected: boolean; onPick: () => void; label: string; hint?: string; ordinal?: number }) {
  return (
    <button type="button" role="option" aria-selected={selected} onClick={onPick}
      className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px] outline-none hover:bg-hover focus-visible:bg-hover', selected && 'bg-hover/70')}>
      {ordinal !== undefined && <span className="tabular w-6 shrink-0 text-right text-[12px] text-faint">{ordinal}</span>}
      <span className="min-w-0 flex-1"><span className="block break-words">{label}</span>{hint && <span className="block text-[12px] text-muted">{hint}</span>}</span>
      {selected && <Icon name="check" size={14} className="shrink-0" />}
    </button>
  );
}

/** The Owner editor gets a copy without sending the note or changing the local draft. */
export function ReportingRulesAction({ text, disabled, onOpen }: { text: string; disabled: boolean; onOpen: (text: string) => void }) {
  const note = text.trim();
  return (
    <button type="button" disabled={disabled || !note || note.startsWith('/')}
      title="Review reporting defaults. Your note stays in the local chat draft." aria-label="Turn this note into reporting defaults"
      onClick={() => onOpen(note)}
      className="flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-[12px] text-muted hover:bg-hover hover:text-fg disabled:opacity-40">
      <Icon name="bars" size={15} /><span className="hidden xl:inline">Report defaults</span>
    </button>
  );
}

/** The Owner workflow editor gets a copy without sending the note or changing the local draft. */
export function ChatWorkflowAction({ text, disabled, onOpen }: { text: string; disabled: boolean; onOpen: (text: string) => void }) {
  const note = text.trim();
  return (
    <button type="button" disabled={disabled || !note || note.startsWith('/')}
      title="Make a chat workflow. Your note stays in the local chat draft." aria-label="Turn this note into a chat workflow"
      onClick={() => onOpen(note)}
      className="flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-[12px] text-muted hover:bg-hover hover:text-fg disabled:opacity-40">
      <Icon name="layers" size={15} /><span className="hidden xl:inline">Workflow</span>
    </button>
  );
}

/** Named calculations. The Owner manages, other team members propose. Gets a copy; never sends the note. */
export function CalculationAction({ text, disabled, onOpen }: { text: string; disabled: boolean; onOpen: (text: string) => void }) {
  const note = text.trim();
  return (
    <button type="button" disabled={disabled || note.startsWith('/')}
      title="Define or propose a named calculation. Your note stays in the local chat draft." aria-label="Make a named calculation from this note"
      onClick={() => onOpen(note)}
      className="flex h-8 items-center gap-1.5 rounded-lg px-1.5 text-[12px] text-muted hover:bg-hover hover:text-fg disabled:opacity-40">
      <Icon name="chart" size={15} /><span className="hidden xl:inline">Calculation</span>
    </button>
  );
}

export interface ComposerHandle { focus: () => void; setText: (t: string) => void }

export const Composer = forwardRef<ComposerHandle, {
  draftKey: string; pinned: boolean;
  agents: Agent[]; clients: Client[]; agentId: AgentId; onAgent: (id: AgentId) => void; clientId: Uuid | null; onClient: (id: Uuid | '') => void;
  onSend: (text: string, terminal: boolean, onPost: () => void) => Promise<boolean>; onStop: () => void; busy: boolean; running: boolean;
  disabledReason?: string | null; autoFocus?: boolean; placeholder?: string;
  /** Owner only. Opens the reporting defaults editor with the unsent text; never sends it. */
  onReportingRules?: (text: string) => void;
  /** Owner only. Opens the chat workflow editor with the unsent text; never sends it. */
  onChatWorkflow?: (text: string) => void;
  /** Owner or active team member. Opens the calculation editor with a copy of the unsent text; never sends it. */
  onCalculation?: (text: string) => void;
}>(function Composer({ draftKey, pinned, agents, clients, agentId, onAgent, clientId, onClient, onSend, onStop, busy, running, disabledReason, autoFocus, placeholder, onReportingRules, onChatWorkflow, onCalculation }, ref) {
  const [text, setText] = useState('');
  const posting = useRef<{ original: string; next: string } | null>(null);
  const [terminal, setTerminal] = useState(false);
  const [menu, setMenu] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { place, space } = usePlacementSpace(box, menu, 325);
  const matches = COMMANDS.filter(c => c.name.startsWith(text.replace(/^\//, '').toLowerCase()));
  const showMenu = menu && matches.length > 0 && !disabledReason;

  const update = (value: string, offerCommands = false) => {
    setText(value);
    if (posting.current) posting.current.next = value;
    writeDraft(draftKey, posting.current ? pendingDraft(posting.current.original, value) : value);
    setMenu(offerCommands && (/^\/\w*$/.test(value) || terminal && /^\w+$/.test(value)));
    setHighlight(0);
  };
  const fill = (value: string) => {
    update(value);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(value.length, value.length);
    });
  };
  useImperativeHandle(ref, () => ({ focus: () => ta.current?.focus(), setText: (value) => {
    setTerminal(false);
    fill(value);
  }}));
  useEffect(() => {
    setText(disabledReason ? '' : readDraft(draftKey));
    setMenu(false);
  }, [draftKey, disabledReason]);
  useEffect(() => { if (autoFocus && !matchMedia('(pointer: coarse)').matches) ta.current?.focus(); }, [autoFocus, draftKey]);
  useEffect(() => {
    const f = () => ta.current?.focus();
    window.addEventListener(FOCUS_COMPOSER, f);
    return () => window.removeEventListener(FOCUS_COMPOSER, f);
  }, []);
  useEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 230) + 'px';
  }, [text]);
  useEffect(() => {
    if (showMenu) document.getElementById(menuId + '-' + highlight)?.scrollIntoView({ block: 'nearest' });
  }, [showMenu, highlight, menuId]);

  const submit = async (value: string) => {
    if (!value.trim() || busy || disabledReason || clientId === null) return;
    setMenu(false);
    await submitDraft({ draftKey, text, posting, setText }, value, onPost => onSend(value.trim(), terminal, onPost));
    ta.current?.focus();
  };
  const choose = (command: string, complete: boolean) => {
    const name = '/' + command;
    if (complete || ['teach', 'suggest', 'artifact', 'dashboard'].includes(command)) fill(name + ' ');
    else void submit(name);
  };
  const canSend = !!text.trim() && !busy && !disabledReason && clientId !== null;
  return (
    <div ref={box} data-composer className={cx('relative rounded-[21px] border bg-surface shadow-composer transition-colors', disabledReason ? 'border-line' : 'border-line-strong focus-within:border-faint')}>
      {showMenu && (
        <div id={menuId} role="listbox" aria-label="Commands" style={{ maxHeight: Math.min(space, 320) }}
          className={cx('scroll-y fade-up absolute inset-x-0 z-30 rounded-2xl border border-line bg-surface p-1.5 text-sm shadow-pop', place === 'up' ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]')}>
          {matches.map(({ name, icon, help }, i) => (
            <button key={name} type="button" id={menuId + '-' + i} role="option" aria-selected={i === highlight} tabIndex={-1}
              onMouseDown={e => e.preventDefault()} onMouseMove={() => setHighlight(i)} onClick={() => choose(name, false)}
              className={cx('flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left sm:gap-3', highlight === i && 'bg-hover')}>
              <Icon name={icon} size={15} className="shrink-0 text-muted" />
              <span className="w-20 shrink-0 font-mono text-[13px]">/{name}</span>
              <span className="text-[12.5px] leading-snug text-muted">{help}</span>
            </button>
          ))}
        </div>
      )}
      {running && !disabledReason && <div className="flex items-center gap-2 border-b border-line px-4 py-2 text-[12px] text-muted">
        <Icon name="chats" size={14} className="shrink-0" />Follow-ups wait here for the current answer.
      </div>}
      {terminal && <div className="flex items-center justify-between px-4 pt-3 font-mono text-xs">
        <span className="text-accent">koup ›</span><span className="text-muted">Koup commands only</span>
      </div>}
      <textarea ref={ta} rows={1} value={text} maxLength={8000} aria-label={terminal ? 'Koup terminal command' : 'Message'} disabled={!!disabledReason} readOnly={busy && (!posting.current || draftKey.includes(':new:'))}
        aria-autocomplete="list" aria-controls={showMenu ? menuId : undefined} aria-activedescendant={showMenu ? menuId + '-' + highlight : undefined}
        placeholder={disabledReason ?? (terminal ? 'Type / for commands' : running ? 'Queue a follow-up or type /' : placeholder)}
        onChange={e => update(e.target.value, true)}
        onBlur={e => { if (!box.current?.contains(e.relatedTarget)) setMenu(false); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.shiftKey) return;
          if (showMenu) {
            if (e.key === 'Escape') { e.preventDefault(); setMenu(false); return; }
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault();
              setHighlight(n => (n + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
              return;
            }
            if (e.key === 'Tab' || e.key === 'Enter') {
              e.preventDefault();
              choose(matches[highlight]?.name ?? matches[0].name, e.key === 'Tab');
              return;
            }
          }
          if (e.key === 'Enter') { e.preventDefault(); void submit(text); }
        }}
        className={cx('block max-h-[230px] min-h-[62px] w-full resize-none bg-transparent px-4 pb-1 text-[16px] leading-relaxed text-fg outline-none placeholder:text-muted focus-visible:outline-none disabled:cursor-not-allowed sm:text-[15px]', terminal ? 'pt-2 font-mono' : 'pt-4')} />
      <div className="relative flex items-center gap-0.5 px-2 pb-2 pt-1">
        <AgentPicker agents={agents} value={agentId} pinned={pinned} onChange={onAgent} disabled={busy || !!disabledReason} />
        <ClientPicker clients={clients} value={clientId} onChange={onClient} disabled={busy || !!disabledReason} />
        <div className="ml-auto flex shrink-0 items-center gap-1 pl-1">
          {text.length > 7000 && <span className="tabular absolute bottom-full right-3 bg-surface px-1 text-xs text-warn">{8000 - text.length} left</span>}
          {onReportingRules && !terminal && <ReportingRulesAction text={text} disabled={!!disabledReason || busy} onOpen={onReportingRules} />}
          {onChatWorkflow && !terminal && <ChatWorkflowAction text={text} disabled={!!disabledReason || busy} onOpen={onChatWorkflow} />}
          {onCalculation && !terminal && <CalculationAction text={text} disabled={!!disabledReason || busy} onOpen={onCalculation} />}
          <button type="button" title="Slash commands" aria-label="Slash commands" aria-expanded={!!showMenu} disabled={!!disabledReason || busy || !!text.trim() && text !== '/'}
            onClick={() => { if (showMenu) setMenu(false); else update('/', true); ta.current?.focus(); }}
            className="grid size-7 place-items-center rounded-lg font-mono text-sm text-muted hover:bg-hover disabled:opacity-40">/</button>
          <button type="button" disabled={!!disabledReason || busy} title={terminal ? 'Back to chat' : 'Koup terminal'} aria-label={terminal ? 'Back to chat' : 'Koup terminal'} aria-pressed={terminal}
            onClick={() => { setTerminal(!terminal); setMenu(false); ta.current?.focus(); }}
            className={cx('flex h-8 items-center gap-1.5 rounded-lg px-1.5 font-mono text-[12px] text-muted hover:bg-hover', terminal && 'bg-accent-soft text-accent')}>
            {terminal ? <Icon name="chat" /> : <span aria-hidden="true" className="font-semibold">&gt;_</span>}
            <span className="hidden xl:inline">{terminal ? 'Chat' : 'Terminal'}</span>
          </button>
          {running && !disabledReason && <button type="button" onClick={onStop} aria-label="Stop current answer" title="Stop current answer"
            className="inline-flex size-8 items-center justify-center rounded-full bg-ink text-ink-fg hover:opacity-85"><span className="size-2.5 rounded-[2px] bg-current" /></button>}
          <button type="button" onClick={() => void submit(text)} disabled={!canSend} aria-label={running ? 'Queue follow-up' : 'Send (Enter)'} title={running ? 'Queue follow-up (Enter)' : 'Send (Enter)'}
            className="inline-flex size-8 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-hover disabled:bg-active disabled:text-faint">
            {busy ? <Spinner size={14} /> : <Icon name="arrowUp" size={16} strokeWidth={2.1} />}
          </button>
        </div>
      </div>
    </div>
  );
});
