'use client';
import { useState } from 'react';
import { agentName } from '@/lib/format';
import { Icon } from '../icons';
import { Markdown } from '../Markdown';
import { cx } from '../ui';
import type { RouteView, ToolView } from './runs';

export const ASK_SPECIALIST = 'ask_specialist';

/** What one ask_specialist call looks like in the chat. Parsed from the tool input and the scrubbed output preview. */
export interface Delegation {
  key: string;
  agentId: string | null;
  question: string;
  state: 'asking' | 'answered' | 'pending' | 'unavailable' | 'failed' | 'stopped';
  answer: string | null;
  /** True when the preview was cut short and the full answer lives on the task. */
  truncated: boolean;
  message: string | null;
  cardId: string | null;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const field = (o: unknown, k: string) => o && typeof o === 'object' && typeof (o as Record<string, unknown>)[k] === 'string' ? (o as Record<string, string>)[k] : null;

/** Read a JSON string value from text that may be cut off mid-value. Returns the decoded prefix and whether it ended. */
function partialString(text: string, key: string): { value: string; complete: boolean } | null {
  const m = new RegExp(`"${key}"\\s*:\\s*"`).exec(text);
  if (!m) return null;
  let out = '';
  for (let i = m.index + m[0].length; i < text.length; i++) {
    const c = text[i];
    if (c === '"') return { value: out, complete: true };
    if (c === '\\') {
      const n = text[++i];
      if (n === undefined) break;
      if (n === 'n') out += '\n';
      else if (n === 't') out += '\t';
      else if (n === 'u') { const hex = text.slice(i + 1, i + 5); if (hex.length < 4) break; out += String.fromCharCode(parseInt(hex, 16)); i += 4; }
      else out += n;
      continue;
    }
    out += c;
  }
  return { value: out, complete: false };
}

/**
 * Hermes reports an MCP tool result as {"result":"<the tool's JSON, as text>"}, and the runtime keeps the first 500
 * characters of that, so the envelope is usually cut short too. Returns the inner text, or the preview when unwrapped.
 */
function unwrapResult(preview: string): string {
  if (!/^\s*\{\s*"result"\s*:\s*"/.test(preview)) return preview;
  try {
    const whole = JSON.parse(preview) as { result?: unknown };
    if (typeof whole?.result === 'string') return whole.result;
  } catch { /* cut short */ }
  return partialString(preview, 'result')?.value ?? preview;
}

/** The runtime keeps only the first 500 characters of a tool result, so the JSON is often cut short. Parse what is there. */
export function readSpecialistOutput(preview: string | undefined): {
  status: 'answered' | 'pending' | 'unavailable' | null; answer: string | null; truncated: boolean; message: string | null; cardId: string | null; agentId: string | null;
} {
  const empty = { status: null, answer: null, truncated: false, message: null, cardId: null, agentId: null };
  if (!preview?.trim()) return empty;
  preview = unwrapResult(preview);
  let parsed: unknown = null;
  try { parsed = JSON.parse(preview); } catch { /* cut short */ }
  if (parsed && typeof parsed === 'object') {
    const status = field(parsed, 'status');
    const because = (parsed as { because?: unknown }).because;
    return {
      status: status === 'answered' || status === 'pending' || status === 'unavailable' ? status : null,
      answer: field(parsed, 'answer'), truncated: false,
      message: field(parsed, 'message') ?? field(because, 'message'),
      cardId: field(parsed, 'card_id'), agentId: field(parsed, 'agent_id'),
    };
  }
  const status = /"status"\s*:\s*"(answered|pending|unavailable)"/.exec(preview)?.[1] as 'answered' | 'pending' | 'unavailable' | undefined;
  const answer = partialString(preview, 'answer');
  const message = partialString(preview, 'message');
  const card = /"card_id"\s*:\s*"([^"]+)"/.exec(preview)?.[1] ?? null;
  return {
    status: status ?? null, answer: answer?.value ?? null, truncated: !!answer && !answer.complete,
    message: message?.value ?? null, cardId: card && UUID.test(card) ? card : null, agentId: /"agent_id"\s*:\s*"([^"]+)"/.exec(preview)?.[1] ?? null,
  };
}

export function delegationsOf(tools: ToolView[], routes: RouteView[] = []): Delegation[] {
  const asks = tools.filter(t => t.name === ASK_SPECIALIST);
  return asks.map((t, i) => {
    const out = readSpecialistOutput(t.outputPreview);
    const agentId = field(t.input, 'agent_id') ?? out.agentId;
    // Fall back to the matching route event for the task id when the preview lost it.
    const route = routes.filter(r => !agentId || r.toAgentId === agentId)[i] ?? null;
    const state: Delegation['state'] = t.status === 'running' ? 'asking'
      : t.status === 'interrupted' ? 'stopped'
      : t.status === 'error' ? 'failed'
      : out.status ?? (out.answer ? 'answered' : 'failed');
    return {
      key: t.key, agentId, question: field(t.input, 'question') ?? '', state,
      answer: state === 'answered' ? out.answer : null, truncated: out.truncated,
      message: out.message, cardId: out.cardId ?? route?.cardId ?? null,
    };
  });
}

const who = (id: string | null) => id === 'account_analyst' ? 'the Analyst' : id ? agentName(id) : 'a specialist';

export function delegationLabel(d: Delegation): string {
  switch (d.state) {
    case 'asking': return `Asking ${who(d.agentId)}`;
    case 'answered': return `Asked ${who(d.agentId)}`;
    case 'pending': return `Asked ${who(d.agentId)} · still working`;
    case 'unavailable': return `Couldn’t ask ${who(d.agentId)}`;
    case 'failed': return `Asking ${who(d.agentId)} failed`;
    case 'stopped': return `Stopped asking ${who(d.agentId)}`;
  }
}

/** A collapsible step: the question asked and, once finished, the specialist's internal answer. */
export function DelegationStep({ delegation: d, onOpenCard, loadFullAnswer }: {
  delegation: Delegation; onOpenCard?: (cardId: string) => void;
  /** Loads the whole answer when the preview was cut short (GET /conversations/:id/delegations/:cardId/answer). */
  loadFullAnswer?: (cardId: string) => Promise<string>;
}) {
  const [full, setFull] = useState<{ state: 'idle' | 'loading' | 'failed' } | { state: 'loaded'; text: string }>({ state: 'idle' });
  const canLoad = d.state === 'answered' && d.truncated && !!d.cardId && !!loadFullAnswer;
  const showFull = () => {
    if (!canLoad || full.state === 'loading') return;
    setFull({ state: 'loading' });
    loadFullAnswer!(d.cardId!).then(text => setFull({ state: 'loaded', text }), () => setFull({ state: 'failed' }));
  };
  const answer = full.state === 'loaded' ? full.text : d.answer;
  const cut = d.truncated && full.state !== 'loaded';
  const icon = d.state === 'asking' ? null : d.state === 'answered' ? 'route' : d.state === 'pending' ? 'clock' : 'alert';
  return (
    <details data-role="delegation" className="group/deleg text-[13px] text-muted">
      <summary className="inline-flex max-w-full cursor-pointer list-none items-center gap-2 rounded-md py-0.5 hover:text-fg [&::-webkit-details-marker]:hidden">
        {icon ? <Icon name={icon} size={14} className={cx('shrink-0', (d.state === 'unavailable' || d.state === 'failed') && 'text-warn')} />
          : <span aria-hidden="true" className="size-3.5 shrink-0 animate-pulse rounded-full bg-accent-soft" />}
        <span role={d.state === 'asking' ? 'status' : undefined} className="truncate">{delegationLabel(d)}</span>
        <Icon name="chevronDown" size={13} className="shrink-0 transition-transform group-open/deleg:rotate-180" />
      </summary>
      <div className="ml-[7px] mt-1.5 flex flex-col gap-2 border-l border-line pb-1 pl-4">
        {d.question && (
          <div>
            <p className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-faint">Question</p>
            <p className="mt-0.5 whitespace-pre-wrap text-fg/85 [overflow-wrap:anywhere]">{d.question}</p>
          </div>
        )}
        {d.state === 'answered' && (
          <div>
            <p className="text-[11.5px] font-medium uppercase tracking-[0.06em] text-faint">Internal answer</p>
            {/* A whole answer is Markdown, tables included. A preview cut mid-sentence stays plain text. */}
            {answer && !cut
              ? <div data-role="delegation-answer" className="mt-0.5 text-fg/85 [&_.md]:text-[13.5px] [&_.md]:leading-[1.6]"><Markdown text={answer} /></div>
              : <p className="mt-0.5 whitespace-pre-wrap text-fg/85 [overflow-wrap:anywhere]">{answer || 'The answer is on the task.'}{cut && '…'}</p>}
            {canLoad && full.state !== 'loaded' && (
              <button type="button" onClick={showFull} disabled={full.state === 'loading'} data-role="delegation-full"
                className="mt-1 text-[12.5px] text-muted underline decoration-line-strong underline-offset-4 hover:text-fg disabled:opacity-60">
                {full.state === 'loading' ? 'Loading the full answer…' : 'Show the full answer'}
              </button>
            )}
            {full.state === 'failed' && <p role="alert" className="mt-1 text-[12.5px]">The full answer isn’t available to you.</p>}
          </div>
        )}
        {d.state === 'pending' && <p>{d.message || 'Still working. The answer will appear in this chat when ready.'}</p>}
        {d.state === 'unavailable' && <p>{d.message || 'The specialist isn’t available for this question.'}</p>}
        {d.state === 'failed' && <p>{d.message || 'The request didn’t complete.'}</p>}
        {d.state === 'stopped' && <p>This run stopped before the specialist replied.</p>}
        {d.cardId && onOpenCard && (
          <button type="button" onClick={() => onOpenCard(d.cardId!)} className="inline-flex w-fit items-center gap-1 text-[12.5px] text-muted underline decoration-line-strong underline-offset-4 hover:text-fg">
            {cut && !canLoad ? 'Read the full answer on the task' : 'Open task'}<Icon name="arrowRight" size={12} />
          </button>
        )}
      </div>
    </details>
  );
}

export function DelegationSteps({ tools, routes, onOpenCard, loadFullAnswer, className }: {
  tools: ToolView[]; routes?: RouteView[]; onOpenCard?: (cardId: string) => void; loadFullAnswer?: (cardId: string) => Promise<string>; className?: string;
}) {
  const list = delegationsOf(tools, routes);
  if (!list.length) return null;
  return <div className={cx('flex flex-col gap-1', className)}>{list.map(d => <DelegationStep key={d.key} delegation={d} onOpenCard={onOpenCard} loadFullAnswer={loadFullAnswer} />)}</div>;
}
