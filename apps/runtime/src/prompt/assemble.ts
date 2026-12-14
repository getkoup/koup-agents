// Layered system prompt assembly (build plan 3.3). Owner: W4.
//
// Each run's system prompt is built here from layers L0..L6 and passed to Hermes
// through HERMES_EPHEMERAL_SYSTEM_PROMPT:
//   L0 Koup core (code, fixed)            L4 knowledge pointer (pinned titles)
//   L1 shared prompt   (<owner_prompt>)   L5 turn context ("This turn")
//   L2 agent prompt    (<agent_prompt>)   L6 core reminder (code, fixed)
//   L3 business rules  (<business_rules>)
// L1 and L2 are the heads of app.prompt_revision, so an Owner edit applies on
// the next run with no session reset. The transcript is never part of the
// system prompt: it travels as prefill (context pack, W2). Stdin carries only
// the user's text, or the brief and data block of ticket and daily cards.
import {
  KOUP_CORE, KOUP_CORE_REMINDER, PROMPT_LAYER_CAPS, PROMPT_TOTAL_BYTES, PROMPT_TOTAL_CAP, SHARED_PROMPT_TARGET,
  type BusinessRule, type PromptInput, type PromptLayer, type SystemPrompt,
} from '@koup-agents/contracts';
import type { Q } from '../db.ts';
import { DAILY_REVIEW_STEPS } from '../daily.ts';
import { pinnedKnowledgeForPrompt } from '../knowledge.ts';
import { rulesForPrompt } from '../rules.ts';
import { escapeDelimited, renderTurnContext, type TurnFacts } from './turn-context.ts';

export type { PromptInput, SystemPrompt, TurnFacts };

/** PromptInput plus what W4 needs beyond the shared contract (recorded in docs/intelligence/contract-changes.md). */
export interface AssembleInput extends PromptInput {
  /** The card input. Stdin is built from its text, brief and data. */
  input?: Record<string, unknown>;
  /** Card facts for L5 (id, origin, correction, retry, artifact). */
  turn?: TurnFacts;
}

export interface AssembledPrompt extends SystemPrompt {
  /** What the runner writes to Hermes's stdin. */
  stdin: string;
}

/** The run event that records which layers and versions a run used. Never carries prompt text. */
export interface PromptLayersEvent { type: 'prompt.layers'; runId: string; layers: PromptLayer[] }

/** The assembled prompt cannot fit the env var cap even after trimming L3 and L4. Fails the run. */
export class PromptTooLarge extends Error {
  readonly code = 'PROMPT_TOO_LARGE';
  constructor(text: string) {
    super(`PROMPT_TOO_LARGE: the system prompt is ${text.length} characters and ${utf8Bytes(text)} bytes; `
      + `the limits are ${PROMPT_TOTAL_CAP} characters and ${PROMPT_TOTAL_BYTES} bytes.`);
  }
}

const encoder = new TextEncoder();
const utf8Bytes = (text: string) => encoder.encode(text).length;
/** Over the character budget, or over the UTF-8 byte budget of the one environment variable that carries it. */
const tooLarge = (text: string) => text.length > PROMPT_TOTAL_CAP || utf8Bytes(text) > PROMPT_TOTAL_BYTES;

export const KNOWLEDGE_POINTER = 'Agency definitions, facts and procedures are in the knowledge store. Call search_knowledge (or get_knowledge for one entry) when a term, metric or process matters and you are not certain of the agency’s meaning.';
const PINNED_MAX = 10;

/**
 * Owner-editable placeholders. Prompts are shared by every user, so the one
 * per-user word (what this user calls their coordinator) is filled in per run.
 */
export function fillPlaceholders(body: string, input: PromptInput): string {
  const persona = input.user.role === 'system' ? '' : input.user.persona.name.trim();
  return body.replaceAll('{persona name}', persona || input.agent.name).replaceAll('{agent name}', input.agent.name);
}

const block = (tag: string, text: string) => `<${tag}>\n${escapeDelimited(text)}\n</${tag}>`;

function rulesLayer(rules: BusinessRule[], full: boolean): string {
  if (!rules.length) return '';
  const scope = (r: BusinessRule) => (r.clientId ? 'this client' : 'agency');
  const header = full
    ? 'Business rules (apply each one when its "applies when" matches the request, even if worded differently):'
    : 'Business rules (titles only; call list_rules for the full instructions):';
  const lines = rules.map(r => {
    const head = `- ${r.title} [${r.ruleKey}, ${r.kind}, ${scope(r)}]. Applies when: ${r.appliesWhen}`;
    if (!full) return head;
    const what = r.kind === 'calculation'
      ? 'Named calculation: run it only with report "calculation" using this name; never compute it yourself.'
      : r.instruction ?? '';
    return what ? `${head}\n  ${what.replace(/\n/g, '\n  ')}` : head;
  });
  // Full text is all or nothing: the caller falls back to titles when it is over the cap.
  // Titles mode keeps within the cap by dropping the tail and saying so.
  let kept = lines.length;
  const render = (n: number) => block('business_rules', [header, ...lines.slice(0, n),
    ...(n < lines.length ? [`- … ${lines.length - n} more rules; call list_rules to see them.`] : [])].join('\n'));
  if (full) return render(kept);
  while (kept > 0 && render(kept).length > PROMPT_LAYER_CAPS.L3) kept--;
  return render(kept);
}

/**
 * L4. Pinned titles are Owner-editable, so they sit in <pinned_knowledge>, escaped, where core rule 7 treats them as
 * data. Titles are dropped from the end (never cut mid-block) to keep L4 within its cap.
 */
function knowledgeLayer(pinned: Array<{ title: string }>, withTitles: boolean): string {
  const titles = withTitles ? pinned.slice(0, PINNED_MAX).map(p => p.title.replace(/\s+/g, ' ').trim()).filter(Boolean) : [];
  const render = (n: number) => n ? `${KNOWLEDGE_POINTER}\nPinned entries (titles only):\n${block('pinned_knowledge', titles.slice(0, n).join('\n'))}` : KNOWLEDGE_POINTER;
  let kept = titles.length;
  while (kept > 0 && render(kept).length > PROMPT_LAYER_CAPS.L4) kept--;
  return render(kept);
}

/**
 * Stdin: the user's text, plus for ticket and daily cards the brief and data block, exactly as the old prompt body
 * did. A daily_run card also gets the daily review steps, which stay in code (plan row 45).
 */
export function stdinFor(input: Record<string, unknown> | undefined, card: PromptInput['card']): string {
  const i = input ?? {};
  const body: string[] = [];
  if (typeof i.text === 'string') body.push(i.text);
  const brief = i.brief ?? card.brief;
  if (typeof brief === 'string') body.push(brief);
  const data = i.data ?? card.data;
  if (data !== undefined && data !== null) body.push(JSON.stringify(data));
  if (body.length === 0) body.push(JSON.stringify(i));
  if (card.kind === 'daily_run') body.push(DAILY_REVIEW_STEPS);
  return body.join('\n\n');
}

/** Which prompt row is this agent's L2: its own, else (custom specialist) its template's. */
async function agentPrompt(q: Q, input: PromptInput) {
  const targets = [input.agent.id, ...(input.agent.template_agent_id ? [input.agent.template_agent_id] : [])];
  const rows = await q`select target, version, body from app.prompt_head where target = any(${[SHARED_PROMPT_TARGET, ...targets]}::text[])`;
  const by = (t: string) => rows.find(r => r.target === t) as { target: string; version: number; body: string } | undefined;
  return { shared: by(SHARED_PROMPT_TARGET), agent: by(input.agent.id) ?? (input.agent.template_agent_id ? by(input.agent.template_agent_id) : undefined) };
}

async function applicableRules(q: Q, input: AssembleInput): Promise<BusinessRule[]> {
  const clientId = input.scope.activeClientId ?? null;
  const ids = [input.agent.id, ...(input.agent.template_agent_id ? [input.agent.template_agent_id] : [])];
  const seen = new Set<string>();
  const out: BusinessRule[] = [];
  for (const id of ids) {
    for (const r of await rulesForPrompt(q, clientId, id)) {
      const key = `${r.ruleKey}:${r.clientId ?? ''}`;
      if (!seen.has(key)) { seen.add(key); out.push(r); }
    }
  }
  return out;
}

export async function buildSystemPrompt(q: Q, input: AssembleInput): Promise<AssembledPrompt> {
  const { shared, agent } = await agentPrompt(q, input);
  const rules = await applicableRules(q, input);
  const pinned = await pinnedKnowledgeForPrompt(q, input.scope.activeClientId ?? null, PINNED_MAX);

  const L0 = KOUP_CORE;
  const L1 = shared ? block('owner_prompt', fillPlaceholders(shared.body, input)) : '';
  const L2 = agent ? block('agent_prompt', fillPlaceholders(agent.body, input)) : '';
  const L5 = renderTurnContext(input, input.turn);
  const L6 = KOUP_CORE_REMINDER;

  const fullRules = rulesLayer(rules, true);
  let L3 = fullRules && fullRules.length <= PROMPT_LAYER_CAPS.L3 ? fullRules : rulesLayer(rules, false);
  let L4 = knowledgeLayer(pinned, true);

  const assemble = () => [L0, L1, L2, L3, L4, L5, L6].filter(Boolean).join('\n\n');
  let text = assemble();
  // Over the total cap: L3 to titles first, then L4 without titles, then no L4. L0, L5 and L6 are never trimmed.
  if (tooLarge(text) && L3 === fullRules) { L3 = rulesLayer(rules, false); text = assemble(); }
  if (tooLarge(text)) { L4 = knowledgeLayer(pinned, false); text = assemble(); }
  if (tooLarge(text)) { L4 = ''; text = assemble(); }
  if (tooLarge(text)) throw new PromptTooLarge(text);

  const layers: PromptLayer[] = [
    { id: 'L0', chars: L0.length },
    ...(L1 ? [{ id: 'L1', version: Number(shared!.version), chars: L1.length }] : []),
    ...(L2 ? [{ id: 'L2', version: Number(agent!.version), chars: L2.length }] : []),
    ...(L3 ? [{ id: 'L3', chars: L3.length }] : []),
    ...(L4 ? [{ id: 'L4', chars: L4.length }] : []),
    { id: 'L5', chars: L5.length },
    { id: 'L6', chars: L6.length },
  ];
  return { text, layers, stdin: stdinFor(input.input, input.card) };
}
