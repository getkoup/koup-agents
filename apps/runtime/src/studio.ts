// Agent studio: the owner's dashboard, shared instructions, custom specialists, improvement history and team proposals.
// Every edit is checked here against a fixed ceiling, so no request can give an agent a reserved function or a special role.
import { randomBytes } from 'node:crypto';
import type { AccessGroup, AccessLevel, AgentKind, User } from '@koup-agents/contracts';
import { z } from 'zod';
import { AGENT_TOOLS, HANDOFF_RULES } from '@koup-agents/db/seed-data';
import { audit } from './audit.ts';
import type { Ctx } from './api/http.ts';
import type { App, Route } from './api/router.ts';
import { db, type Q, type Tx } from './db.ts';
import { getKillSwitch } from './settings.ts';
import { promptHead, writePromptRevision } from './prompt/revisions.ts';
import { bad, conflict, forbidden, iso, isoReq, isUuid, notFound, scrub, type Row } from './util.ts';

// ---- policy -------------------------------------------------------------------------------------------------------------

export const STUDIO_MODELS = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-luna'];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh'] as const;
/** Chat-capable specialists with no power to change ads, approve, review or contact a client. Only these can be cloned. */
export const TEMPLATE_IDS = ['account_analyst', 'sales_manager', 'creative_head'];
/** Functions tied to one built-in role. Never granted, moved or removed from the studio. */
export const RESERVED_TOOLS: ReadonlySet<string> = new Set([
  'route_to_agent', 'ask_specialist', 'check_access', 'booking_counts', 'propose_change', 'submit_review', 'confirm_change', 'complete_follow_up',
  'read_client_group', 'post_to_client_group', 'submit_creative', 'submit_qc',
]);
/** Without these an agent cannot read or finish its own work. */
export const CORE_TOOLS: ReadonlySet<string> = new Set(['koup_context', 'get_card', 'update_my_card']);
const SAFETY_AGENTS: ReadonlySet<string> = new Set(['safety_check', 'safety_reviewer']);
const NEVER_RECEIVES: ReadonlySet<string> = new Set(['mother', 'safety_check', 'safety_reviewer']);
/** Steps of a fixed pipeline, or agents that can contact a client. Only the built-in routes into them are offered. */
const RESTRICTED_RECEIVERS: ReadonlySet<string> = new Set(['creative_team_manager', 'image_ads', 'video_editor', 'qc_agent', 'qc_reviewer', 'client_liaison', 'account_success']);
const MAX_CUSTOM_AGENTS = 30;
const MAX_PENDING_PER_USER = 10;
export const MAX_INSTRUCTIONS = 6000;

const TOOL_INFO: Record<string, { label: string; description: string }> = {
  koup_context: { label: 'Know the request', description: 'See who is asking and which accounts they can use.' },
  get_card: { label: 'Open a card', description: 'Read one card and its latest activity.' },
  update_my_card: { label: 'Update its own card', description: 'Write progress and results on its own work.' },
  list_clients: { label: 'List clients', description: 'See the clients the person asking can use.' },
  resolve_client: { label: 'Find a client', description: 'Match a name or number to one client.' },
  describe_data: { label: 'Browse the data catalog', description: 'See which tables and columns are available.' },
  query_data: { label: 'Query client data', description: 'Run read-only questions on permitted client data.' },
  report: { label: 'Run standard reports', description: 'Client KPIs, bookings and ad performance. Agent 1 tasks also require Meta Manager or Creative Head reporting access.' },
  booking_counts: { label: 'Check booking counts', description: 'Read daily totals with Account Analyst report access and complete GHL connections for the client.' },
  read_board: { label: 'Read the board', description: 'See cards for clients in scope.' },
  record_finding: { label: 'Record a finding', description: 'Save a labelled conclusion with evidence on its card.' },
  handoff: { label: 'Hand work to others', description: 'Pass work for one client to an approved agent.' },
  route_to_agent: { label: 'Route questions', description: 'Send a question to the right agent.' },
  ask_specialist: { label: 'Ask specialists', description: 'Ask a specialist a question and use its answer in the reply.' },
  check_access: { label: 'Check access', description: 'Check if a route is allowed.' },
  propose_change: { label: 'Propose ad changes', description: 'Send a change to the safety check.' },
  submit_review: { label: 'Review changes', description: 'Give the independent safety verdict.' },
  confirm_change: { label: 'Confirm changes', description: 'Confirm an applied change and schedule follow-ups.' },
  complete_follow_up: { label: 'Close follow-ups', description: 'Record whether a change helped.' },
  read_client_group: { label: 'Read client groups', description: 'Read recent client group messages.' },
  post_to_client_group: { label: 'Post to client groups', description: 'Send a message a client can see.' },
  submit_creative: { label: 'Submit creative', description: 'Send ad variants to quality check.' },
  submit_qc: { label: 'Submit quality check', description: 'Pass or fail ad variants.' },
};
const toolInfo = (tool: string) => ({ tool, ...(TOOL_INFO[tool] ?? { label: tool.replace(/_/g, ' '), description: 'Built-in function.' }) });

export interface AgentConfig {
  name: string; description: string; instructions: string; enabled: boolean;
  model: string | null; reasoningEffort: string | null; maxTurns: number;
  tools: string[]; handoffs: string[];
}
export interface AgentRef { id: string; kind: AgentKind; templateAgentId: string | null }
export interface Policy {
  name: boolean; instructions: boolean; enabled: boolean; model: boolean; tools: boolean; handoffs: boolean;
  /**
   * W4: the agent's versioned prompt (app.prompt_revision) is Owner-editable through /api/prompts and
   * accepted proposals. `instructions` is always false: the legacy column is frozen and read-only.
   */
  prompt: boolean;
  /** Tools the owner may turn on or off. Everything else the agent holds stays as it is. */
  toolChoices: string[];
  reason: string | null;
}

export const isCustom = (id: string) => id.startsWith('custom_');
/** W4: shown when someone tries to edit the frozen instructions field. */
export const INSTRUCTIONS_MOVED = 'Instructions moved into the agent prompt. Edit it under Prompts.';
const seedIdOf = (a: AgentRef) => (isCustom(a.id) ? a.templateAgentId ?? '' : a.id);

export function policyFor(a: AgentRef): Policy {
  const none: Policy = { name: false, instructions: false, enabled: false, model: false, tools: false, handoffs: false, prompt: false, toolChoices: [], reason: null };
  if (a.kind === 'human') return { ...none, reason: 'A person does this job. Assign work from the board.' };
  if (a.kind === 'code') return { ...none, reason: 'This role is code with fixed limits. It has no instructions to edit.' };
  if (SAFETY_AGENTS.has(a.id)) return { ...none, reason: 'The safety review stays fixed, so nobody can loosen it from here.' };
  const ceiling = AGENT_TOOLS[seedIdOf(a)] ?? [];
  const toolChoices = ceiling.filter((t) => !RESERVED_TOOLS.has(t) && !CORE_TOOLS.has(t));
  if (a.id === 'mother') {
    return { ...none, prompt: true, model: true, reason: 'Mother is the front door, so its functions and availability are fixed.' };
  }
  return { name: isCustom(a.id), instructions: false, enabled: true, model: true, tools: toolChoices.length > 0, handoffs: ceiling.includes('handoff'), prompt: true, toolChoices, reason: null };
}

export function canHandTo(from: AgentRef, to: { id: string }): boolean {
  if (from.id === to.id || NEVER_RECEIVES.has(to.id) || !policyFor(from).handoffs) return false;
  if (!RESTRICTED_RECEIVERS.has(to.id)) return true;
  const seedId = seedIdOf(from);
  return HANDOFF_RULES.some(([f, t]) => f === seedId && t === to.id);
}

const SECRET_RE = /\b(?:sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}|\bAKIA[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+[A-Za-z0-9._-]{20,}/;
/** Normalises text and refuses anything that looks like a credential. */
export function cleanText(label: string, text: string): string {
  const t = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (scrub(t) !== t || SECRET_RE.test(t)) throw bad(`${label} looks like it contains a key or token. Remove it first.`);
  return t;
}

const uniq = (xs: string[]) => [...new Set(xs)].sort();
const sameSet = (a: string[], b: string[]) => a.length === b.length && uniq(a).join() === uniq(b).join();

export type ConfigPatch = Partial<AgentConfig>;
/** Applies a patch inside the agent's policy. `known` holds every agent that exists. Throws a 400 on anything outside it. */
export function applyPatch(ref: AgentRef, current: AgentConfig, patch: ConfigPatch, known: { id: string; name: string }[]): AgentConfig {
  const p = policyFor(ref);
  const deny = (what: string) => bad(p.reason ?? `${what} cannot be changed for this agent.`);
  const next: AgentConfig = { ...current, tools: uniq(current.tools), handoffs: uniq(current.handoffs) };

  if (patch.name !== undefined && patch.name.trim() !== current.name) {
    if (!p.name) throw deny('The name');
    next.name = cleanText('The name', patch.name);
    if (known.some((k) => k.id !== ref.id && k.name.toLowerCase() === next.name.toLowerCase())) throw bad('Another agent already has that name.');
  }
  if (patch.description !== undefined && patch.description.trim() !== current.description) {
    if (!p.name) throw deny('The description');
    next.description = cleanText('The description', patch.description);
  }
  if (patch.instructions !== undefined) {
    const text = cleanText('The instructions', patch.instructions);
    if (text !== current.instructions) {
      if (!p.instructions) throw p.prompt ? bad(INSTRUCTIONS_MOVED) : deny('Instructions');
      next.instructions = text;
    }
  }
  if (patch.enabled !== undefined && patch.enabled !== current.enabled) {
    if (!p.enabled) throw deny('Availability');
    next.enabled = patch.enabled;
  }
  for (const k of ['model', 'reasoningEffort', 'maxTurns'] as const) {
    const v = patch[k];
    if (v === undefined || v === current[k]) continue;
    if (!p.model) throw deny('The model');
    if (k === 'model' && !STUDIO_MODELS.includes(String(v))) throw bad('Unknown model.');
    Object.assign(next, { [k]: v });
  }
  if (patch.tools !== undefined) {
    const want = uniq(patch.tools);
    const fixed = current.tools.filter((t) => !p.toolChoices.includes(t));
    const outside = want.filter((t) => !p.toolChoices.includes(t) && !fixed.includes(t));
    if (outside.length) throw bad(`This agent cannot be given: ${outside.map((t) => toolInfo(t).label).join(', ')}.`);
    const tools = uniq([...fixed, ...want]);
    if (!sameSet(tools, current.tools)) {
      if (!p.tools) throw deny('Skills');
      next.tools = tools;
    }
  }
  if (patch.handoffs !== undefined) {
    const want = uniq(patch.handoffs);
    if (!sameSet(want, current.handoffs)) {
      if (!p.handoffs) throw deny('Handoffs');
      // A route that is already there may stay; only new ones are checked.
      for (const id of want) {
        const target = known.find((k) => k.id === id);
        if (!target) throw bad('One of those agents no longer exists.');
        if (!current.handoffs.includes(id) && !canHandTo(ref, target)) throw bad(`This agent cannot hand work to ${target.name}.`);
      }
      next.handoffs = want;
    }
  }
  if (!next.tools.includes('handoff') && next.handoffs.length) {
    if (patch.handoffs?.length) throw bad('Turn on "Hand work to others" before choosing who receives work.');
    next.handoffs = [];
  }
  return next;
}

export interface FieldChange { field: keyof AgentConfig | 'prompt'; label: string; before: string; after: string; added?: string[]; removed?: string[] }
const FIELD_LABEL: Record<keyof AgentConfig, string> = {
  name: 'Name', description: 'What it does', instructions: 'Shared instructions', enabled: 'Availability', model: 'Model',
  reasoningEffort: 'Thinking effort', maxTurns: 'Turn limit', tools: 'Skills', handoffs: 'Can hand work to',
};
export function diffConfig(a: AgentConfig, b: AgentConfig, nameOf: (id: string) => string = (id) => id): FieldChange[] {
  const out: FieldChange[] = [];
  for (const field of Object.keys(FIELD_LABEL) as (keyof AgentConfig)[]) {
    const label = FIELD_LABEL[field];
    if (field === 'tools' || field === 'handoffs') {
      if (sameSet(a[field], b[field])) continue;
      const show = (id: string) => (field === 'tools' ? toolInfo(id).label : nameOf(id));
      const added = uniq(b[field]).filter((x) => !a[field].includes(x)).map(show);
      const removed = uniq(a[field]).filter((x) => !b[field].includes(x)).map(show);
      out.push({ field, label, before: uniq(a[field]).map(show).join(', '), after: uniq(b[field]).map(show).join(', '), added, removed });
    } else if (a[field] !== b[field]) {
      const show = (v: unknown) => (field === 'enabled' ? (v ? 'On' : 'Off') : v == null ? '' : String(v));
      out.push({ field, label, before: show(a[field]), after: show(b[field]) });
    }
  }
  return out;
}

/** Rebuilds a saved version inside today's rules. Anything no longer allowed is left out and named in `skipped`. */
export function restorePatch(ref: AgentRef, current: AgentConfig, saved: AgentConfig, known: { id: string; name: string }[]): { patch: ConfigPatch; skipped: string[] } {
  const p = policyFor(ref);
  const skipped: string[] = [];
  const patch: ConfigPatch = {};
  if (p.name) { patch.name = saved.name; patch.description = saved.description; }
  if (p.instructions) patch.instructions = saved.instructions;
  else if (saved.instructions !== current.instructions) skipped.push('Instructions (moved into the agent prompt; restore it under Prompts)');
  if (p.enabled) patch.enabled = saved.enabled;
  if (p.model) {
    if (saved.model && STUDIO_MODELS.includes(saved.model)) patch.model = saved.model; else if (saved.model !== current.model) skipped.push(`Model ${saved.model ?? 'none'}`);
    patch.reasoningEffort = saved.reasoningEffort; patch.maxTurns = saved.maxTurns;
  }
  if (p.tools) {
    const allowed = (t: string) => p.toolChoices.includes(t) || current.tools.includes(t);
    patch.tools = saved.tools.filter(allowed);
    skipped.push(...saved.tools.filter((t) => !allowed(t)).map((t) => toolInfo(t).label));
  }
  if (p.handoffs) {
    const on = patch.tools ? patch.tools.includes('handoff') : current.tools.includes('handoff');
    const allowed = (id: string) => { const k = known.find((x) => x.id === id); return !!k && (current.handoffs.includes(id) || canHandTo(ref, k)); };
    patch.handoffs = on ? saved.handoffs.filter(allowed) : [];
    skipped.push(...saved.handoffs.filter((id) => !allowed(id)).map((id) => `Handoff to ${known.find((k) => k.id === id)?.name ?? id}`));
  }
  return { patch, skipped };
}

export function newAgentId(name: string, rand = randomBytes(4).toString('hex')): string {
  const slug = name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30).replace(/_+$/, '');
  return `custom_${slug || 'agent'}_${rand}`;
}

// ---- request bodies -------------------------------------------------------------------------------------------------------

const nameS = z.string().trim().min(3, 'must be at least 3 characters').max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} &'.-]*$/u, 'can use letters, numbers, spaces and & \' . -');
const descriptionS = z.string().trim().min(10, 'must be at least 10 characters').max(240);
const instructionsS = z.string().max(MAX_INSTRUCTIONS);
const idList = z.array(z.string().min(1).max(64)).max(40);
const noteS = z.string().trim().max(500).optional();
const version = z.number().int().min(0);

export const patchSchema = z.object({
  name: nameS, description: descriptionS, instructions: instructionsS, enabled: z.boolean(),
  model: z.string().max(60), reasoningEffort: z.enum(EFFORTS), maxTurns: z.number().int().min(1).max(40), tools: idList, handoffs: idList,
}).partial().strict();
export const changeSchema = z.object({ version, patch: patchSchema, note: noteS, confirm: z.boolean().default(false), toolsApproved: z.boolean().default(false) }).strict();
export const revertSchema = z.object({ version, toVersion: z.number().int().min(1), note: noteS, confirm: z.boolean().default(false) }).strict();
export const createSchema = z.object({
  templateId: z.string().max(64), name: nameS, description: descriptionS, instructions: instructionsS.default(''),
  tools: idList, handoffs: idList.default([]),
  toolsApproved: z.literal(true, { errorMap: () => ({ message: 'approve the skills before creating the agent' }) }),
}).strict();
export const suggestionSchema = z.object({
  agentId: z.string().min(1).max(64), text: z.string().trim().min(5, 'must be at least 5 characters').max(2000),
  expectedUserId: z.string().uuid().optional(),
}).strict();
export const reviewSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('accept'), version, instructions: instructionsS, note: noteS, confirm: z.boolean().default(false) }).strict(),
  z.object({ decision: z.literal('decline'), note: noteS }).strict(),
]);

// ---- reads ----------------------------------------------------------------------------------------------------------------

const refOf = (r: Row): AgentRef => ({ id: r.id, kind: r.kind, templateAgentId: r.template_agent_id ?? null });
const N = (v: unknown) => Number(v ?? 0);

async function knownAgents(q: Q): Promise<{ id: string; name: string; kind: AgentKind; enabled: boolean }[]> {
  const rows = await q`select id, name, kind, enabled from app.agent order by sort, name`;
  return rows.map((r: Row) => ({ id: r.id, name: r.name, kind: r.kind, enabled: r.enabled }));
}

async function configOf(q: Q, a: Row): Promise<AgentConfig> {
  const tools = await q`select tool from app.agent_tool where agent_id = ${a.id}`;
  const routes = await q`select to_agent from app.handoff_rule where from_agent = ${a.id}`;
  return {
    name: a.name, description: a.description, instructions: a.instructions, enabled: a.enabled, model: a.model ?? null,
    reasoningEffort: a.reasoning_effort ?? null, maxTurns: N(a.max_turns),
    tools: uniq(tools.map((r: Row) => r.tool as string)), handoffs: uniq(routes.map((r: Row) => r.to_agent as string)),
  };
}

const snapshotSchema = z.object({
  name: z.string(), description: z.string(), instructions: z.string(), enabled: z.boolean(), model: z.string().nullable(),
  reasoningEffort: z.string().nullable(), maxTurns: z.number(), tools: z.array(z.string()), handoffs: z.array(z.string()),
});
const parseSnapshot = (v: unknown): AgentConfig | null => { const r = snapshotSchema.safeParse(v); return r.success ? r.data : null; };

export type LiveState = 'off' | 'paused' | 'working' | 'queued' | 'waiting' | 'idle';
export function liveState(a: { enabled: boolean; kind: AgentKind; running: number; queued: number; waiting: number }, killed: boolean): LiveState {
  if (!a.enabled) return 'off';
  if (a.running > 0) return 'working';
  if (killed && a.kind !== 'human') return 'paused';
  return a.queued > 0 ? 'queued' : a.waiting > 0 ? 'waiting' : 'idle';
}

async function studioAgents(q: Q, killed: boolean, only: string | null = null) {
  const rows = await q`
    select a.id, a.name, a.description, a.kind, a.access_group, a.enabled, a.model, a.reasoning_effort, a.max_turns, a.template_agent_id, a.config_version,
           t.name as template_name, length(a.instructions) as instructions_length,
           c.total as cards_total, c.week as cards_week, c.running as cards_running, c.queued as cards_queued, c.waiting as cards_waiting, c.failed_week,
           r.total as runs_total, r.week as runs_week, r.live as runs_live, r.last_at as last_run_at, s.pending as suggestions_pending,
           r.succeeded_week, r.unsuccessful_week, r.avg_success_ms
    from app.agent a
    left join app.agent t on t.id = a.template_agent_id
    left join (select agent_id, count(*) as total, count(*) filter (where created_at > now() - interval '7 days') as week,
                 count(*) filter (where status = 'running') as running,
                 count(*) filter (where status = 'queued' and (not_before is null or not_before <= now())) as queued,
                 count(*) filter (where status in ('waiting_child', 'waiting_human') or (status = 'queued' and not_before > now())) as waiting,
                 count(*) filter (where status = 'failed' and finished_at > now() - interval '7 days') as failed_week
               from app.card where (${only}::text is null or agent_id = ${only}) group by agent_id) c on c.agent_id = a.id
    left join (select agent_id, count(*) as total, count(*) filter (where started_at > now() - interval '7 days') as week,
                 count(*) filter (where status in ('starting', 'running')) as live, max(started_at) as last_at,
                 count(*) filter (where status = 'succeeded' and finished_at > now() - interval '7 days') as succeeded_week,
                 count(*) filter (where status in ('failed', 'timed_out') and finished_at > now() - interval '7 days') as unsuccessful_week,
                 round(avg(duration_ms) filter (where status = 'succeeded' and finished_at > now() - interval '7 days')) as avg_success_ms
               from app.run where (${only}::text is null or agent_id = ${only}) group by agent_id) r on r.agent_id = a.id
    left join (select agent_id, count(*) as pending from app.agent_suggestion where status = 'pending' group by agent_id) s on s.agent_id = a.id
    where (${only}::text is null or a.id = ${only})
    order by a.sort, a.name`;
  return rows.map((r: Row) => {
    // AI work runs as separate copies (app.run). A code or human role has no runs, so its running cards are the count.
    const running = r.kind === 'ai' ? N(r.runs_live) : N(r.cards_running);
    const counts = {
      cards: N(r.cards_total), cardsWeek: N(r.cards_week), runs: N(r.runs_total), runsWeek: N(r.runs_week),
      running, queued: N(r.cards_queued), waiting: N(r.cards_waiting), failedWeek: N(r.failed_week),
      succeededWeek: N(r.succeeded_week), unsuccessfulWeek: N(r.unsuccessful_week),
      avgSuccessMsWeek: r.avg_success_ms == null ? null : N(r.avg_success_ms),
    };
    return {
      id: r.id as string, name: r.name as string, description: r.description as string, kind: r.kind as AgentKind,
      accessGroup: (r.access_group ?? null) as AccessGroup | null, enabled: r.enabled as boolean, custom: isCustom(r.id),
      templateId: (r.template_agent_id ?? null) as string | null, templateName: (r.template_name ?? null) as string | null,
      model: (r.model ?? null) as string | null, reasoningEffort: (r.reasoning_effort ?? null) as string | null, maxTurns: N(r.max_turns),
      version: N(r.config_version), hasInstructions: N(r.instructions_length) > 0, pendingSuggestions: N(r.suggestions_pending),
      canChat: r.kind === 'ai' && r.access_group !== null && r.enabled === true,
      counts, live: liveState({ enabled: r.enabled, kind: r.kind, ...counts }, killed), lastRunAt: iso(r.last_run_at),
    };
  });
}

/** The parts of a card that say what it is about. Withheld unless the viewer may open the card. */
export function workText(r: Row): { cardId: string | null; title: string; private: boolean; clientName: string | null; person: string | null; progress: string | null; error: string | null } {
  if (r.visible !== true) return { cardId: null, title: 'Private work', private: true, clientName: null, person: null, progress: null, error: null };
  return {
    cardId: r.id, title: scrub(String(r.title)), private: false, clientName: r.client_name ?? null, person: r.person ?? null,
    progress: r.progress ? scrub(String(r.progress)) : null, error: r.status === 'failed' && r.last_error ? scrub(String(r.last_error)).slice(0, 300) : null,
  };
}

const CURSOR_RE = /^([0-9T:. +-]{19,40})~([0-9a-f-]{36})$/i;
/**
 * Active work (running first) or finished work, newest first. Limit is capped.
 * Cards the viewer may not open (other people's private chats, unassigned clients) keep only agent, state and timing.
 */
async function work(q: Q, p: { viewerId: string; state: 'active' | 'recent'; agentId: string | null; limit: number; cursor: string | null }) {
  const m = p.cursor ? CURSOR_RE.exec(p.cursor) : null;
  if (p.cursor && (!m || !isUuid(m[2]) || Number.isNaN(Date.parse(m[1]!.replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00'))))) throw bad('Bad cursor.');
  const rows = await q`
    select c.id, c.title, c.kind, c.status, c.agent_id, a.name as agent_name, a.kind as agent_kind, cl.name as client_name, u.display_name as person,
           c.interactive, c.progress, c.last_error, c.not_before, app_private.card_visible(${p.viewerId}::uuid, c) as visible, c.created_at, c.started_at, c.finished_at, c.finished_at::text as finished_key,
           r.status as run_status, r.duration_ms, r.model, r.tokens
    from app.card c join app.agent a on a.id = c.agent_id join app.app_user u on u.id = c.acting_user_id
    left join app.client_roster cl on cl.client_id = c.client_id
    left join lateral (select status, duration_ms, model, tokens from app.run x where x.card_id = c.id order by x.started_at desc limit 1) r on true
    where (${p.agentId}::text is null or c.agent_id = ${p.agentId}) and not app_private.prompt_test_card(c)
      and ${p.state === 'active' ? q`c.status in ('running', 'queued', 'waiting_child', 'waiting_human')` : q`c.finished_at is not null and c.status in ('done', 'failed', 'cancelled')`}
      and ${m ? q`(c.finished_at, c.id) < (${m[1]!}::text::timestamptz, ${m[2]!}::uuid)` : q`true`}
    order by ${p.state === 'active' ? q`(c.status = 'running') desc, (c.status = 'queued') desc, c.created_at desc` : q`c.finished_at desc, c.id desc`}
    limit ${p.limit + 1}`;
  const page = rows.slice(0, p.limit);
  const last = page[page.length - 1] as Row | undefined;
  return {
    items: page.map((r: Row) => ({
      ...workText(r),
      kind: r.kind as string, status: r.status as string, agentId: r.agent_id as string, agentName: r.agent_name as string, agentKind: r.agent_kind as AgentKind, interactive: r.interactive as boolean,
      notBefore: iso(r.not_before), createdAt: isoReq(r.created_at), startedAt: iso(r.started_at), finishedAt: iso(r.finished_at),
      runStatus: (r.run_status ?? null) as string | null, durationMs: r.duration_ms == null ? null : N(r.duration_ms),
      model: r.visible === true && typeof r.model === 'string' ? r.model : null,
      tokens: r.visible === true && r.tokens?.total != null ? N(r.tokens.total) : null,
    })),
    nextCursor: p.state === 'recent' && rows.length > p.limit && last ? `${last.finished_key}~${last.id}` : null,
  };
}

function mapRevision(r: Row, previous: AgentConfig | null, nameOf: (id: string) => string) {
  const snapshot = parseSnapshot(r.snapshot);
  return {
    id: r.id as string, version: N(r.version), kind: r.kind as string, note: (r.note ?? null) as string | null, restoredVersion: r.restored_version == null ? null : N(r.restored_version),
    createdBy: (r.created_by ?? null) as string | null, createdAt: isoReq(r.created_at), changedFields: ((r.changed_fields ?? []) as string[]).map((f) => FIELD_LABEL[f as keyof AgentConfig] ?? f),
    changes: snapshot && previous ? diffConfig(previous, snapshot, nameOf) : [], restorable: snapshot !== null,
  };
}

const mapSuggestion = (r: Row) => ({
  id: r.id as string, agentId: r.agent_id as string, agentName: r.agent_name as string, person: r.person as string, text: r.text as string, status: r.status as 'pending' | 'accepted' | 'declined',
  reviewNote: (r.review_note ?? null) as string | null, reviewedBy: (r.reviewer ?? null) as string | null, reviewedAt: iso(r.reviewed_at),
  version: r.revision_version == null ? null : N(r.revision_version), createdAt: isoReq(r.created_at),
});
async function suggestions(q: Q, f: { status?: string | null; agentId?: string | null; userId?: string | null; id?: string | null; limit: number }) {
  const rows = await q`
    select s.*, a.name as agent_name, u.display_name as person, v.display_name as reviewer, r.version as revision_version
    from app.agent_suggestion s join app.agent a on a.id = s.agent_id join app.app_user u on u.id = s.user_id
    left join app.app_user v on v.id = s.reviewed_by_user_id left join app.agent_revision r on r.id = s.revision_id
    where (${f.status ?? null}::text is null or s.status = ${f.status ?? null}) and (${f.agentId ?? null}::text is null or s.agent_id = ${f.agentId ?? null})
      and (${f.userId ?? null}::uuid is null or s.user_id = ${f.userId ?? null}) and (${f.id ?? null}::uuid is null or s.id = ${f.id ?? null})
    order by (s.status = 'pending') desc, s.created_at desc limit ${f.limit}`;
  return rows.map(mapSuggestion);
}

// ---- writes ---------------------------------------------------------------------------------------------------------------

/** One studio write at a time, so versions, names and handoff pairs cannot race or deadlock. */
const lockStudio = (tx: Tx) => tx`select pg_advisory_xact_lock(hashtext('koup_agents.studio'))`;

async function addRevision(tx: Tx, p: { agentId: string; version: number; kind: string; config: AgentConfig; fields: string[]; note?: string | null; restored?: number | null; userId: string | null }): Promise<string> {
  const [r] = await tx`
    insert into app.agent_revision (agent_id, version, kind, snapshot, changed_fields, note, restored_version, created_by_user_id)
    values (${p.agentId}, ${p.version}, ${p.kind}, ${tx.json(p.config as never)}, ${p.fields}::text[], ${p.note || null}, ${p.restored ?? null}, ${p.userId}) returning id`;
  return r!.id as string;
}

async function writeSets(tx: Tx, id: string, c: AgentConfig): Promise<void> {
  await tx`delete from app.agent_tool where agent_id = ${id} and not (tool = any (${c.tools}::text[]))`;
  await tx`insert into app.agent_tool (agent_id, tool) select ${id}, x from unnest(${c.tools}::text[]) x on conflict do nothing`;
  await tx`delete from app.handoff_rule where from_agent = ${id} and not (to_agent = any (${c.handoffs}::text[]))`;
  await tx`insert into app.handoff_rule (from_agent, to_agent) select ${id}, x from unnest(${c.handoffs}::text[]) x on conflict do nothing`;
}

interface ChangeRequestInput {
  agentId: string; version: number; note?: string | null; confirm: boolean; kind: 'edit' | 'suggestion' | 'revert'; user: User; restored?: number; toolsApproved?: boolean;
  build: (ref: AgentRef, current: AgentConfig, known: { id: string; name: string }[]) => Promise<{ patch: ConfigPatch; skipped?: string[] }>;
}
/** Shared path for edits, reverts and accepted proposals: lock, check the version, validate, preview, then (when confirmed) save with history and audit. */
async function change(tx: Tx, p: ChangeRequestInput) {
  if (p.confirm) await lockStudio(tx);
  const [a] = p.confirm ? await tx`select * from app.agent where id = ${p.agentId} for update` : await tx`select * from app.agent where id = ${p.agentId}`;
  if (!a) throw notFound('No such agent.');
  if (N(a.config_version) !== p.version) throw conflict('Someone saved a newer version of this agent. Reload it and review your change again.');
  const ref = refOf(a);
  const known = await knownAgents(tx);
  const nameOf = (id: string) => known.find((k) => k.id === id)?.name ?? id;
  const current = await configOf(tx, a);
  const { patch, skipped = [] } = await p.build(ref, current, known);
  const next = applyPatch(ref, current, patch, known);
  const changes = diffConfig(current, next, nameOf);
  if (!changes.length) throw bad(p.kind === 'revert' ? 'The agent already matches that version.' : 'Nothing has changed.');

  const addedTools = next.tools.filter((t) => !current.tools.includes(t));
  const warnings: string[] = [];
  if (skipped.length) warnings.push(`Not restored because it is no longer allowed: ${skipped.join(', ')}.`);
  // The access check cancels work that the new settings no longer allow (Dispatcher.recheckAccess).
  if (current.enabled && !next.enabled) {
    const [n] = await tx`select count(*) as n from app.card where agent_id = ${p.agentId} and status in ('queued', 'running', 'waiting_child', 'waiting_human')`;
    warnings.push(N(n?.n) ? `Turning it off cancels its ${N(n?.n)} active ${N(n?.n) === 1 ? 'card' : 'cards'}.` : 'Nobody can use it while it is off.');
  }
  const dropped = current.handoffs.filter((id) => !next.handoffs.includes(id));
  if (dropped.length) {
    const [n] = await tx`select count(*) as n from app.card c join app.card parent on parent.id = c.parent_card_id where parent.agent_id = ${p.agentId} and c.kind = 'handoff'
                         and c.agent_id = any (${dropped}::text[]) and c.status in ('queued', 'running', 'waiting_child', 'waiting_human')`;
    if (N(n?.n)) warnings.push(`${N(n?.n)} active ${N(n?.n) === 1 ? 'card' : 'cards'} it handed to ${dropped.map(nameOf).join(', ')} will be cancelled.`);
  }
  if (addedTools.length) warnings.push(`New skills are available to everyone who can use this agent: ${addedTools.map((t) => toolInfo(t).label).join(', ')}.`);
  const offTargets = next.handoffs.filter((id) => known.some((k) => k.id === id && !k.enabled));
  if (next.enabled && offTargets.length) warnings.push(`${offTargets.map(nameOf).join(', ')} is off, so it cannot receive work.`);
  const preview = { saved: false, version: p.version, changes, warnings, needsToolApproval: p.kind === 'edit' && addedTools.length > 0, revisionId: null as string | null };
  if (!p.confirm) return preview;
  if (preview.needsToolApproval && !p.toolsApproved) throw bad('Approve the new skills before saving.');

  // Record the state being replaced when history does not already hold it (first edit, or a change made outside the studio).
  let v = N(a.config_version);
  const [last] = await tx`select snapshot from app.agent_revision where agent_id = ${p.agentId} order by version desc limit 1`;
  const saved = last ? parseSnapshot(last.snapshot) : null;
  if (!saved || diffConfig(saved, current).length) {
    v += 1;
    await addRevision(tx, { agentId: p.agentId, version: v, kind: 'baseline', config: current, fields: saved ? diffConfig(saved, current).map((c) => c.field) : [], userId: null });
  }
  v += 1;
  await tx`update app.agent set name = ${next.name}, description = ${next.description}, instructions = ${next.instructions}, enabled = ${next.enabled}, model = ${next.model},
             reasoning_effort = ${next.reasoningEffort}, max_turns = ${next.maxTurns}, config_version = ${v}, updated_at = now() where id = ${p.agentId}`;
  await writeSets(tx, p.agentId, next);
  const fields = changes.map((c) => c.field);
  const revisionId = await addRevision(tx, { agentId: p.agentId, version: v, kind: p.kind, config: next, fields, note: p.note, restored: p.restored, userId: p.user.id });
  await audit(tx, {
    actorKind: 'user', actorUserId: p.user.id, agentId: p.agentId, action: p.kind === 'revert' ? 'agent_revert' : 'agent_update', targetType: 'agent', targetId: p.agentId, outcome: 'allowed',
    details: {
      version: v, kind: p.kind, fields, ...(p.restored ? { restoredVersion: p.restored } : {}),
      toolsAdded: addedTools, toolsRemoved: current.tools.filter((t) => !next.tools.includes(t)),
      handoffsAdded: next.handoffs.filter((t) => !current.handoffs.includes(t)), handoffsRemoved: current.handoffs.filter((t) => !next.handoffs.includes(t)),
    },
  });
  return { ...preview, saved: true, version: v, revisionId };
}

/**
 * W4: an accepted team proposal becomes a new version of the agent's prompt (its own, or a first own copy when it
 * still uses its template's). `body` is the full prompt the Owner reviewed. The studio history records the acceptance
 * as an agent revision so the proposal keeps its revision link; the agent's settings do not change.
 */
async function acceptIntoPrompt(tx: Tx, p: { agentId: string; version: number; body: string; note: string; confirm: boolean; user: User }) {
  if (p.confirm) await lockStudio(tx);
  const [a] = p.confirm ? await tx`select * from app.agent where id = ${p.agentId} for update` : await tx`select * from app.agent where id = ${p.agentId}`;
  if (!a) throw notFound('No such agent.');
  if (N(a.config_version) !== p.version) throw conflict('Someone saved a newer version of this agent. Reload it and review your change again.');
  const ref = refOf(a);
  if (!policyFor(ref).prompt) throw bad(policyFor(ref).reason ?? 'This agent has no editable prompt.');
  const body = cleanText('The prompt', p.body);
  const own = await promptHead(tx, p.agentId);
  const current = own ?? (ref.templateAgentId ? await promptHead(tx, ref.templateAgentId) : null);
  if (current && current.body === body) throw bad('Nothing has changed.');
  const changes: FieldChange[] = [{ field: 'prompt', label: 'Agent prompt', before: current?.body ?? '', after: body }];
  const preview = { saved: false, version: p.version, changes, warnings: [] as string[], needsToolApproval: false, revisionId: null as string | null };
  if (!p.confirm) return preview;
  const revision = await writePromptRevision(tx, { target: p.agentId, body, baseVersion: own?.version ?? null, authorId: p.user.id, note: p.note });
  const config = await configOf(tx, a);
  const v = N(a.config_version) + 1;
  await tx`update app.agent set config_version = ${v}, updated_at = now() where id = ${p.agentId}`;
  const revisionId = await addRevision(tx, { agentId: p.agentId, version: v, kind: 'suggestion', config, fields: ['prompt'], note: p.note, userId: p.user.id });
  await audit(tx, { actorKind: 'user', actorUserId: p.user.id, agentId: p.agentId, action: 'prompt_save', targetType: 'prompt', targetId: p.agentId, outcome: 'allowed',
    details: { version: revision.version, chars: body.length, via: 'agent_suggestion', agentVersion: v } });
  return { ...preview, saved: true, version: v, revisionId };
}

// ---- routes ---------------------------------------------------------------------------------------------------------------

/** Owner only. `auth: 'kill'` would log these refusals as kill-switch attempts, so the check lives here. */
async function requireOwner(c: Ctx): Promise<void> {
  if (c.user.canKillSwitch && !c.viewer) return;
  await audit(db(), { actorKind: 'user', actorUserId: (c.viewer ?? c.user).id, action: 'access_denied', targetType: 'studio', targetId: c.url.pathname.slice(0, 120), outcome: 'denied', details: { reason: 'owner only', method: c.req.method } });
  throw forbidden('Only the owner can manage agents.');
}
const owner = (method: string, path: string, handler: (c: Ctx, app: App) => Promise<unknown>): Route =>
  ({ method, path, auth: 'user', async handler(c, app) { await requireOwner(c); return handler(c, app); } });

const limitOf = (c: Ctx, fallback: number, max: number) => Math.min(max, Math.max(1, Math.trunc(Number(c.url.searchParams.get('limit'))) || fallback));

async function templates(q: Q) {
  const rows = await q`select * from app.agent where id = any (${TEMPLATE_IDS}::text[]) and kind = 'ai' and access_group is not null and hermes_profile is not null and enabled order by sort`;
  const known = await knownAgents(q);
  return rows.map((r: Row) => {
    const ref: AgentRef = { id: newAgentId(r.name, '0000'), kind: 'ai', templateAgentId: r.id };
    const policy = policyFor(ref);
    return {
      id: r.id as string, name: r.name as string, description: r.description as string, accessGroup: r.access_group as AccessGroup, model: r.model as string | null,
      coreTools: (AGENT_TOOLS[r.id as string] ?? []).filter((t) => CORE_TOOLS.has(t)).map(toolInfo), toolChoices: policy.toolChoices.map(toolInfo),
      handoffChoices: known.filter((k) => canHandTo(ref, k)).map(({ id, name, kind, enabled }) => ({ id, name, kind, enabled })),
    };
  });
}

async function activityDays(q: Q, tz: string, agentId: string | null = null) {
  const days = await q`
    with d as (select generate_series(0, 13) as back), span as (select ((now() at time zone ${tz}::text)::date - back) as day from d),
    cards as (select (created_at at time zone ${tz}::text)::date as day, count(*) as n from app.card
              where created_at > now() - interval '15 days' and (${agentId}::text is null or agent_id = ${agentId}) group by 1),
    runs as (select (started_at at time zone ${tz}::text)::date as day, count(*) as n from app.run
             where started_at > now() - interval '15 days' and (${agentId}::text is null or agent_id = ${agentId}) group by 1)
    select to_char(span.day, 'YYYY-MM-DD') as day, coalesce(cards.n, 0) as cards, coalesce(runs.n, 0) as runs
    from span left join cards on cards.day = span.day left join runs on runs.day = span.day order by span.day`;
  return days.map((r: Row) => ({ day: r.day as string, cards: N(r.cards), runs: N(r.runs) }));
}

// Built-in transfers in submit_creative, submit_qc and the safety gate are not editable handoff rules.
const fixedRoutes = new Map([
  ['image_ads', { skill: 'submit_creative', to: ['qc_agent'] }],
  ['qc_agent', { skill: 'submit_qc', to: ['image_ads', 'qc_reviewer'] }],
  ['safety_check', { skill: null, to: ['safety_reviewer', 'account_success'] }],
]);

interface SkillRow {
  id: string; name: string; kind: AgentKind; level: AccessLevel; enabled: boolean; allowed: string[]; recipients: string[];
}
const assigned = (r: SkillRow) => r.enabled && r.kind === 'ai' && N(r.level) > 0;

function skillAccess(r: SkillRow, rows: SkillRow[]) {
  const allowed = new Set<string>(assigned(r) ? r.allowed : []);
  // Liaison handoffs run as the system on incoming client messages only.
  if (r.id === 'client_liaison') allowed.delete('handoff');
  const fixed = fixedRoutes.get(r.id);
  const recipients: string[] = fixed?.to ?? r.recipients;
  const targets = rows.filter((b) => recipients.includes(b.id));
  // The coordinator routes questions dynamically. A human handoff creates an assignment.
  const transfer = r.id === 'mother' ? 'ask_specialist' : fixed?.skill ?? 'handoff';
  const myHandoffs = !allowed.has(transfer) ? [] : r.id === 'mother'
    ? rows.filter((b) => b.id !== 'mother' && assigned(b))
    : targets.filter((b) => b.enabled && N(b.level) >= (b.kind === 'human' ? 2 : 1));
  // A transfer grant alone cannot complete a call without an eligible recipient.
  if (!myHandoffs.length) allowed.delete(transfer);
  return { allowed, targets, myHandoffs };
}

// Settings reads only grants. Never project a teammate's activity or shared configuration here.
export async function specialistGrants(q: Q, userId: string) {
  const rows = await q<SkillRow[]>`
    select a.id, a.name, a.kind, a.enabled, app_private.agent_level(${userId},a.id) as level,
      array(select tool from app.agent_tool t where t.agent_id=a.id
        and app_private.tool_allowed(${userId},a.id,t.tool) order by tool) as allowed,
      array(select to_agent from app.handoff_rule where from_agent=a.id) as recipients
    from app.agent a where a.access_group is not null order by a.sort, a.name limit 100`;
  return rows.filter(r => assigned(r) || (r.kind === 'human' && r.enabled && r.level === 2)).map(r => {
    const { allowed } = skillAccess(r, rows);
    return { id: r.id, name: r.name, kind: r.kind, level: r.level,
      // Old grants may still name tools the MCP server no longer exposes.
      skills: [...allowed].filter(tool => Object.hasOwn(TOOL_INFO, tool)).map(tool => ({ tool, label: TOOL_INFO[tool]!.label })) };
  });
}

// The admin directory includes shared setup. The personal list only exposes usable AI agents and skills.
// The same database checks used when running a tool include individual limits and ask-only access.
async function directory(c: Ctx, setup: boolean) {
  const userId = c.user.id;
  const team = setup && c.user.canKillSwitch && !c.viewer;
  const rows = await db()<(Row & SkillRow)[]>`
    select a.id, a.name, a.description, a.kind, a.access_group, a.enabled, a.model, a.reasoning_effort, a.max_turns,
      a.instructions, a.config_version, a.updated_at, t.name as template_name, app_private.agent_level(${userId}, a.id) as level,
      array(select tool from app.agent_tool x where x.agent_id = a.id order by tool) as tools,
      array(select tool from app.agent_tool x where x.agent_id = a.id and app_private.tool_allowed(${userId}, a.id, x.tool)) as allowed,
      array(select to_agent from app.handoff_rule where from_agent = a.id) as recipients,
      (select count(*) from app.run r join app.card w on w.id = r.card_id
       where r.agent_id = a.id and r.status in ('starting', 'running')
       and (${team} or (w.acting_user_id = ${userId} and app_private.card_visible(${userId}, w)))) as running
    from app.agent a left join app.agent t on t.id = a.template_agent_id order by a.sort, a.name`;
  return { agents: rows.filter((r) => setup || assigned(r)).map((r) => {
    const { allowed, targets, myHandoffs } = skillAccess(r, rows);
    return {
      id: r.id as string, name: r.name as string, description: r.description as string, kind: r.kind as AgentKind,
      accessGroup: r.access_group as AccessGroup | null, enabled: r.enabled as boolean, custom: isCustom(r.id),
      myLevel: N(r.level) as AccessLevel, counts: { running: N(r.running) },
      tools: (r.tools as string[]).filter((t) => setup || allowed.has(t)).map((t) => ({
        ...toolInfo(t), reserved: RESERVED_TOOLS.has(t), allowed: allowed.has(t),
      })),
      myHandoffs: myHandoffs.map((b) => b.name as string),
      ...(setup && {
        templateName: r.template_name as string | null, model: r.model as string | null, reasoningEffort: r.reasoning_effort as string | null,
        maxTurns: N(r.max_turns), instructions: r.instructions as string, version: N(r.config_version), updatedAt: iso(r.updated_at),
        handsTo: targets.map((b) => b.name as string),
      }),
    };
  }) };
}

export const studioRoutes: Route[] = [
  owner('GET', '/studio/overview', async (c) => {
    const q = db();
    const kill = await getKillSwitch(q);
    const [agents, templateList, [pending]] = [await studioAgents(q, kill.enabled), await templates(q), await q`select count(*) as n from app.agent_suggestion where status = 'pending'`];
    return {
      agents, templates: templateList, paused: kill.enabled, pendingSuggestions: N(pending?.n), at: new Date().toISOString(),
      days: await activityDays(q, c.cfg.timezone),
    };
  }),

  owner('GET', '/studio/work', async (c) => {
    const sp = c.url.searchParams;
    const state = sp.get('state') ?? 'active';
    if (state !== 'active' && state !== 'recent') throw bad('state must be active or recent.');
    return work(db(), { viewerId: c.user.id, state, agentId: sp.get('agentId') || null, limit: limitOf(c, 30, 100), cursor: state === 'recent' ? sp.get('cursor') : null });
  }),

  owner('GET', '/studio/agents/:id', async (c) => {
    const q = db();
    const id = c.params.id!;
    const [a] = await q`select * from app.agent where id = ${id}`;
    if (!a) throw notFound('No such agent.');
    const kill = await getKillSwitch(q);
    const ref = refOf(a);
    const policy = policyFor(ref);
    const known = await knownAgents(q);
    const nameOf = (x: string) => known.find((k) => k.id === x)?.name ?? x;
    const config = await configOf(q, a);
    const [agent] = await studioAgents(q, kill.enabled, id);
    const revs = await q`select r.*, u.display_name as created_by from app.agent_revision r left join app.app_user u on u.id = r.created_by_user_id where r.agent_id = ${id} order by r.version desc limit 31`;
    const incoming = await q`select from_agent from app.handoff_rule where to_agent = ${id}`;
    const sources = new Set(incoming.map((r: Row) => r.from_agent as string));
    for (const [from, route] of fixedRoutes) if (route.to.includes(id)) sources.add(from);
    const [people] = await q`select count(*) as n from app.app_user u where u.active and u.role <> 'system' and app_private.agent_level(u.id, ${id}) >= 1`;
    return {
      agent, config, policy: { ...policy, toolChoices: undefined }, version: N(a.config_version), updatedAt: iso(a.updated_at), people: N(people?.n), models: STUDIO_MODELS,
      tools: [...config.tools.filter((t) => !policy.toolChoices.includes(t)).map((t) => ({ ...toolInfo(t), on: true, locked: true, reserved: RESERVED_TOOLS.has(t) })),
        ...policy.toolChoices.map((t) => ({ ...toolInfo(t), on: config.tools.includes(t), locked: !policy.tools, reserved: false }))],
      handoffChoices: known.filter((k) => config.handoffs.includes(k.id) || canHandTo(ref, k)),
      handsTo: (fixedRoutes.get(id)?.to ?? config.handoffs).map(nameOf),
      receivesFrom: [...sources].map((id) => ({ id, name: nameOf(id) })),
      revisions: revs.slice(0, 30).map((r: Row, i: number) => mapRevision(r, parseSnapshot((revs[i + 1] as Row | undefined)?.snapshot), nameOf)),
      suggestions: await suggestions(q, { agentId: id, limit: 30 }),
      days: await activityDays(q, c.cfg.timezone, id),
      active: (await work(q, { viewerId: c.user.id, state: 'active', agentId: id, limit: 10, cursor: null })).items,
      recent: (await work(q, { viewerId: c.user.id, state: 'recent', agentId: id, limit: 10, cursor: null })).items,
    };
  }),

  owner('POST', '/studio/agents', async (c) => {
    const body = await c.body(createSchema);
    if (!TEMPLATE_IDS.includes(body.templateId)) throw bad('Choose one of the listed specialists to start from.');
    const id = newAgentId(body.name);
    await db().begin(async (tx) => {
      await lockStudio(tx);
      const [t] = await tx`select * from app.agent where id = ${body.templateId} and kind = 'ai' and access_group is not null and hermes_profile is not null and enabled`;
      if (!t) throw bad('That specialist is off, so it cannot be copied now.');
      const [n] = await tx`select count(*) filter (where id like 'custom\\_%') as custom, max(sort) as sort from app.agent`;
      if (N(n?.custom) >= MAX_CUSTOM_AGENTS) throw bad(`You already have ${MAX_CUSTOM_AGENTS} custom agents.`);
      const ref: AgentRef = { id, kind: 'ai', templateAgentId: t.id };
      const known = await knownAgents(tx);
      const core = (AGENT_TOOLS[t.id as string] ?? []).filter((x) => CORE_TOOLS.has(x));
      const blank: AgentConfig = { name: '', description: '', instructions: '', enabled: true, model: t.model ?? null, reasoningEffort: t.reasoning_effort ?? null, maxTurns: N(t.max_turns), tools: core, handoffs: [] };
      // W4: Owner instructions become the agent's own prompt v1 (template prompt plus "Agency additions", as 0020
      // folds them in); with none, the agent uses its template's prompt. The legacy column stays empty.
      const additions = cleanText('The instructions', body.instructions);
      const config = applyPatch(ref, blank, { name: body.name, description: body.description, tools: body.tools, handoffs: body.handoffs }, known);
      await tx`insert into app.agent (id, name, kind, access_group, hermes_profile, model, reasoning_effort, max_turns, timeout_ms, enabled, description, sort, instructions, template_agent_id, created_by_user_id, config_version)
               values (${id}, ${config.name}, 'ai', ${t.access_group}, ${id}, ${config.model}, ${config.reasoningEffort}, ${config.maxTurns}, ${t.timeout_ms}, true, ${config.description},
                       ${N(n?.sort) + 1}, ${config.instructions}, ${t.id}, ${c.user.id}, 1)`;
      await writeSets(tx, id, config);
      await addRevision(tx, { agentId: id, version: 1, kind: 'create', config, fields: [], note: `Started from ${t.name}`, userId: c.user.id });
      if (additions) {
        const base = await promptHead(tx, t.id as string);
        await writePromptRevision(tx, { target: id, baseVersion: null, authorId: c.user.id, note: `Started from ${t.name}`,
          body: (base ? base.body + '\n\n' : '') + '## Agency additions\n' + additions });
      }
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, agentId: id, action: 'agent_create', targetType: 'agent', targetId: id, outcome: 'allowed',
        details: { name: config.name, templateId: t.id, tools: config.tools, handoffs: config.handoffs, toolsApproved: true } });
    });
    return { id };
  }),

  owner('POST', '/studio/agents/:id/changes', async (c) => {
    const body = await c.body(changeSchema);
    return db().begin((tx) => change(tx, { agentId: c.params.id!, version: body.version, note: body.note, confirm: body.confirm, kind: 'edit', user: c.user, toolsApproved: body.toolsApproved, build: async () => ({ patch: body.patch }) }));
  }),

  owner('POST', '/studio/agents/:id/revert', async (c) => {
    const body = await c.body(revertSchema);
    return db().begin((tx) => change(tx, {
      agentId: c.params.id!, version: body.version, note: body.note, confirm: body.confirm, kind: 'revert', user: c.user, restored: body.toVersion,
      build: async (ref, current, known) => {
        const [r] = await tx`select snapshot from app.agent_revision where agent_id = ${c.params.id!} and version = ${body.toVersion}`;
        const saved = r ? parseSnapshot(r.snapshot) : null;
        if (!saved) throw notFound('No such version.');
        return restorePatch(ref, current, saved, known);
      },
    }));
  }),

  owner('GET', '/studio/suggestions', async (c) => {
    const status = c.url.searchParams.get('status');
    if (status && !['pending', 'accepted', 'declined'].includes(status)) throw bad('Unknown status.');
    return { suggestions: await suggestions(db(), { status, agentId: c.url.searchParams.get('agentId') || null, limit: limitOf(c, 50, 100) }) };
  }),

  owner('POST', '/studio/suggestions/:id/review', async (c) => {
    const id = c.params.id!;
    if (!isUuid(id)) throw notFound('No such proposal.');
    const body = await c.body(reviewSchema);
    return db().begin(async (tx) => {
      const [s] = await tx`select * from app.agent_suggestion where id = ${id} for update`;
      if (!s) throw notFound('No such proposal.');
      if (s.status !== 'pending') throw conflict('This proposal was already reviewed.');
      const details = { suggestionId: id, suggestedBy: s.user_id as string };
      if (body.decision === 'decline') {
        await tx`update app.agent_suggestion set status = 'declined', review_note = ${body.note || null}, reviewed_by_user_id = ${c.user.id}, reviewed_at = now() where id = ${id}`;
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, agentId: s.agent_id, action: 'agent_suggestion_declined', targetType: 'agent_suggestion', targetId: id, outcome: 'info', details });
        return { saved: true, version: null, changes: [], warnings: [], needsToolApproval: false, revisionId: null };
      }
      const result = await acceptIntoPrompt(tx, { agentId: s.agent_id, version: body.version, body: body.instructions, note: body.note || 'Accepted a team proposal', confirm: body.confirm, user: c.user });
      if (result.saved) {
        await tx`update app.agent_suggestion set status = 'accepted', review_note = ${body.note || null}, reviewed_by_user_id = ${c.user.id}, reviewed_at = now(), revision_id = ${result.revisionId} where id = ${id}`;
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, agentId: s.agent_id, action: 'agent_suggestion_accepted', targetType: 'agent_suggestion', targetId: id, outcome: 'allowed', details: { ...details, version: result.version } });
      }
      return result;
    });
  }),

  { method: 'GET', path: '/studio/directory', auth: 'admin', handler: (c) => directory(c, true) },
  { method: 'GET', path: '/agent-capabilities', auth: 'user', handler: (c) => directory(c, false) },

  // Anyone who can use an agent can propose a shared improvement. The author always comes from the session.
  { method: 'GET', path: '/agent-suggestions', auth: 'user', async handler(c) {
    if (c.viewer) throw forbidden('Your suggestions are private while viewing another account.');
    const expected = c.url.searchParams.get('expectedUserId');
    if (expected !== null && expected !== c.user.id) throw forbidden('Your account changed. Reopen suggestions.');
    return { suggestions: await suggestions(db(), { userId: c.user.id, limit: limitOf(c, 30, 50) }) };
  } },
  { method: 'POST', path: '/agent-suggestions', auth: 'user', async handler(c) {
    const body = await c.body(suggestionSchema);
    if (body.expectedUserId && body.expectedUserId !== c.user.id) throw forbidden('Your account changed. Reopen suggestions.');
    const text = cleanText('Your proposal', body.text);
    if (text.length < 5) throw bad('Use at least 5 characters for your proposal.');
    const q = db();
    const [a] = await q`select id, name, kind, access_group, enabled, template_agent_id from app.agent where id = ${body.agentId}`;
    const [grant] = await q`select app_private.agent_level(${c.user.id}, ${body.agentId}) as level`;
    // The same answer for a missing agent and one this person cannot use.
    if (!a || a.kind !== 'ai' || !a.enabled || N(grant?.level) < 1 || !policyFor(refOf(a)).prompt) {
      await audit(q, { actorKind: 'user', actorUserId: c.user.id, action: 'access_denied', targetType: 'agent', targetId: body.agentId, outcome: 'denied', details: { via: 'agent_suggestion' } });
      throw forbidden('You can only suggest improvements for agents you can use.');
    }
    const id = await q.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext(${`koup_agents.suggest.${c.user.id}`}))`;
      const open = await tx`select agent_id, text from app.agent_suggestion where user_id = ${c.user.id} and status = 'pending'`;
      if (open.some((r: Row) => r.agent_id === a.id && r.text === text)) throw conflict('You already sent this proposal. It is waiting for review.');
      if (open.length >= MAX_PENDING_PER_USER) throw conflict(`You have ${MAX_PENDING_PER_USER} proposals waiting. Wait for a review before sending more.`);
      const [s] = await tx`insert into app.agent_suggestion (agent_id, user_id, text) values (${a.id}, ${c.user.id}, ${text}) returning id`;
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, agentId: a.id, action: 'agent_suggestion', targetType: 'agent_suggestion', targetId: s!.id, outcome: 'info', details: { length: text.length } });
      return s!.id as string;
    });
    const [suggestion] = await suggestions(q, { id, userId: c.user.id, limit: 1 });
    return { suggestion };
  } },
];
