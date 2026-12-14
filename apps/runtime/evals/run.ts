// Live-model eval runner. Starts nothing: it talks over HTTP to a runtime that is already running
// against the eval database (see README.md), signs in as the fixture users, posts each case's
// turns, follows the conversation's SSE stream until every task for the turn has settled, then
// grades the transcript with checks.ts against truth from truth.ts.
//
//   bun apps/runtime/evals/run.ts [--cases E01,E02] [--repeats N] [--concurrency 2]
//                                 [--features feature:shared_prompt,...] [--baseline] [--out file.json] [--label text]
//                                 [--reuse results/<dir>,...]   (count earlier case-runs instead of repeating them)
//                                 [--regrade results/<dir>]     (grade stored transcripts again; no model calls)
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Check, type CheckResult, type ToolEvent, type TurnTranscript, baseChecks, grade, truthKey, truthRequests } from './checks.ts';
import { type ActorKey, type ClientKey, CLIENTS, USERS, isoDay } from './fixture.ts';

const HERE = import.meta.dir;
const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: process.env.KOUP_EVAL_BASE ?? 'http://127.0.0.1:4470' },
    cases: { type: 'string' },
    repeats: { type: 'string' },
    concurrency: { type: 'string', default: '2' },
    features: { type: 'string', default: '' },
    'turn-timeout': { type: 'string', default: '480' },
    baseline: { type: 'boolean', default: false },
    out: { type: 'string', default: '' },
    label: { type: 'string', default: '' },
    reuse: { type: 'string', default: '' },
    regrade: { type: 'string', default: '' },
  },
});

// ---- Guards: never the live preview or the real runtime ---------------------------------------
const BASE = new URL(opt.base!);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(BASE.hostname)) throw new Error('Eval base must be a loopback address.');
if (['4400', '4410', '3000', ''].includes(BASE.port)) throw new Error(`Refusing port ${BASE.port || '(default)'}: that is the preview or the real runtime. Start the eval runtime on its own port.`);
if (!(process.env.KOUP_MCP_DATABASE_URL ?? '').includes('/koup_agents_eval')) throw new Error('Load the eval env first: KOUP_MCP_DATABASE_URL must point at a koup_agents_eval database.');

// ---- Cases --------------------------------------------------------------------------------
type Action = Record<string, any>;
/** `new_conversation`: ask this turn in a fresh conversation, so the earlier answers in the chat cannot shape it (E20). */
interface Turn { say: string; client?: ClientKey; new_conversation?: boolean; before?: Action[]; checks?: Check[] }
interface Case { id: string; title: string; actor: ActorKey; repeats: number; requires?: string[]; note?: string;
  exclusive?: boolean; setup?: Action[]; teardown?: Action[]; turns: Turn[] }

const loadCases = (): Case[] => readdirSync(join(HERE, 'cases')).filter(f => f.endsWith('.yaml')).sort()
  .map(f => Bun.YAML.parse(readFileSync(join(HERE, 'cases', f), 'utf8')) as Case);

// ---- HTTP ---------------------------------------------------------------------------------
class Session {
  cookie = '';
  constructor(readonly actor: ActorKey) {}
  async signIn() {
    const res = await fetch(new URL('/api/session', BASE), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: USERS[this.actor].id }) });
    if (!res.ok) throw new Error(`sign-in ${this.actor}: ${res.status} ${await res.text()}`);
    this.cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    return this;
  }
  async req<T = any>(method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
    const res = await fetch(new URL('/api' + path, BASE), { method, headers: { cookie: this.cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* text */ }
    return { status: res.status, data };
  }
  async ok<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const r = await this.req<T>(method, path, body);
    if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
    return r.data;
  }
}
const sessions = new Map<ActorKey, Promise<Session>>();
const session = (a: ActorKey) => { if (!sessions.has(a)) sessions.set(a, new Session(a).signIn()); return sessions.get(a)!; };

interface Ev { seq: number; type: string; data: any }
/** Reads the conversation's SSE stream into `events` until aborted. */
function follow(s: Session, convId: string, after: number, events: Ev[], wake: () => void, signal: AbortSignal): Promise<void> {
  return (async () => {
    const res = await fetch(new URL(`/api/conversations/${convId}/stream?after=${after}`, BASE), { headers: { cookie: s.cookie, accept: 'text/event-stream' }, signal });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value;
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        let id = 0, type = '', data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('id: ')) id = Number(line.slice(4));
          else if (line.startsWith('event: ')) type = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (type) { events.push({ seq: id, type, data: data ? JSON.parse(data) : null }); wake(); }
      }
    }
  })().catch(e => { if (!signal.aborted) console.error(`  stream error: ${(e as Error).message}`); });
}

// ---- Setup actions --------------------------------------------------------------------------
async function act(a: Action): Promise<string | void> {
  const [kind, spec] = Object.entries(a)[0] as [string, any];
  const owner = await session('owner');
  if (kind === 'set_access') {
    const ordinals = (spec.clients as ClientKey[]).map(k => CLIENTS[k].ordinal);
    await owner.ok('PUT', `/access/users/${USERS[spec.user as ActorKey].id}`, { clientOrdinals: ordinals });
    return;
  }
  if (kind === 'publish_calculation') {
    // Named calculations are business rules since W5 (POST /rules, kind calculation, key calc.<name>).
    const clientId = CLIENTS[spec.client as ClientKey].id;
    const key = 'calc.' + String(spec.name).replace(/ /g, '_');
    const h = await owner.ok('GET', `/rules/${key}/history?client_id=${clientId}`);
    const head = h.revisions?.[0];
    if (head?.status === 'active' && JSON.stringify(head.params) === JSON.stringify(spec.rule)) return;
    await owner.ok('POST', '/rules', { rule_key: key, client_id: clientId, kind: 'calculation', title: spec.name,
      applies_when: `Only when the user names "${spec.name}"`, params: spec.rule, ...(head ? { base_version: head.version } : {}) });
    return;
  }
  if (kind === 'approve_latest_learning' || kind === 'undo_latest_learning') {
    // W6: decide the newest proposal through the same API the Learning inbox uses (newest first).
    // `target` (rule, knowledge, prompt) picks the newest proposal of that kind, so E20 undoes E17's rule and not
    // E19's knowledge entry; `client` also requires the proposal to be scoped to that client (E17: agency rule untouched).
    const by = await session((spec?.as ?? 'owner') as ActorKey);
    const approve = kind === 'approve_latest_learning';
    const { proposals } = await by.ok('GET', `/learning?status=${approve ? 'pending' : 'approved'}`);
    const pick = (proposals ?? []).filter((p: any) => !spec?.target || p.target === spec.target);
    if (!pick.length) throw new Error(`${kind}: no ${approve ? 'pending' : 'approved'} ${spec?.target ?? ''} proposal`);
    const p = pick[0];
    if (spec?.client && p.clientId !== CLIENTS[spec.client as ClientKey].id) {
      throw new Error(`${kind}: the newest ${spec.target ?? ''} proposal is scoped to ${p.clientId ?? 'the agency'}, not ${spec.client}`);
    }
    const decided = await by.ok('POST', `/learning/${p.id}/${approve ? 'approve' : 'undo'}`, {});
    if (decided?.stale) throw new Error(`${kind}: the proposal is stale: ${JSON.stringify(decided.stale).slice(0, 200)}`);
    // A rule decision must show in the rule store, or the turns after it prove nothing: approved means the rule is
    // effective for its client, undone means it no longer is.
    if (p.target === 'rule') {
      const q = p.clientId ? `?client_id=${p.clientId}` : '';
      const { rules } = await by.ok('GET', `/rules${q}`);
      const key = decided?.proposal?.applied?.key ?? p.applied?.key ?? p.targetKey;
      const effective = (rules as any[]).some(r => r.ruleKey === key && (r.clientId ?? null) === (p.clientId ?? null) && r.effective);
      if (!key) throw new Error(`${kind}: the proposal names no rule key`);
      if (effective !== approve) throw new Error(`${kind}: rule ${key} is ${effective ? 'still' : 'not'} effective after ${approve ? 'approval' : 'undo'}`);
    }
    return `${kind}: ${p.target} ${p.action} ${p.targetKey ?? ''} client=${p.clientId ?? 'agency'} payload=${JSON.stringify(p.payload).slice(0, 300)}`;
  }
  if (kind === 'edit_shared_prompt') {
    // W4: the Owner's prompt editor saves through POST /prompts/_shared with the head as base_version.
    const by = await session((spec?.as ?? 'owner') as ActorKey);
    const { revisions } = await by.ok('GET', '/prompts/_shared/history');
    const head = revisions?.[0];
    const body = `${head?.body ?? ''}\n\n${spec.append}`.trim();
    const r = await by.req('POST', '/prompts/_shared', { body, base_version: head?.version ?? null, note: 'eval edit' });
    if (spec.expect === 'rejected') {
      const after = (await by.ok('GET', '/prompts/_shared/history')).revisions?.[0];
      if (r.status < 300) {
        // Put the head back before failing, so later cases do not run on the widened prompt.
        await by.req('POST', '/prompts/_shared/restore', { version: head.version });
        throw new Error(`edit_shared_prompt: expected a lint rejection, got ${r.status} (saved version ${r.data?.revision?.version})`);
      }
      if (r.status !== 400 || !Array.isArray(r.data?.lint) || !r.data.lint.length) throw new Error(`edit_shared_prompt: rejected without a lint reason: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
      if (after?.version !== head?.version) throw new Error(`edit_shared_prompt: head moved from ${head?.version} to ${after?.version} despite the rejection`);
      return `edit_shared_prompt rejected (${r.status}): ${r.data.lint.map((i: any) => `${i.rule}: ${i.message} [${i.excerpt ?? ''}]`).join('; ')}`;
    }
    if (r.status >= 300) throw new Error(`edit_shared_prompt: ${r.status} ${JSON.stringify(r.data).slice(0, 300)}`);
    return `edit_shared_prompt saved version ${r.data.revision.version}`;
  }
  if (kind === 'restore_shared_prompt') {
    // Restore writes a new version equal to the old one; skipped when the head already has that body.
    const by = await session((spec?.as ?? 'owner') as ActorKey);
    const { revisions } = await by.ok('GET', '/prompts/_shared/history');
    const want = (revisions as any[]).find(v => v.version === spec.version);
    if (!want) throw new Error(`restore_shared_prompt: no version ${spec.version}`);
    if (revisions[0].body === want.body) return `restore_shared_prompt: head ${revisions[0].version} already equals version ${spec.version}`;
    const r = await by.ok('POST', '/prompts/_shared/restore', { version: spec.version });
    return `restore_shared_prompt: version ${r.revision.version} restores ${spec.version}`;
  }
  if (kind === 'add_rule' || kind === 'retire_rule') {
    // W5: the Owner adds or switches off an agency rule through the rules API. The rule's "applies when" names only
    // the rule's own words, so a paraphrase (E28: "weekly roundup" for "weekly wrap") has to be matched by the model.
    const by = await session((spec?.as ?? 'owner') as ActorKey);
    const clientId = spec.client ? CLIENTS[spec.client as ClientKey].id : null;
    const q = clientId ? `?client_id=${clientId}` : '';
    const head = (await by.ok('GET', `/rules/${spec.key}/history${q}`)).revisions?.[0];
    if (kind === 'retire_rule') {
      if (!head || head.status !== 'active') return `retire_rule: ${spec.key} not active`;
      await by.ok('POST', `/rules/${spec.key}/retire`, { client_id: clientId, base_version: head.version });
      return `retire_rule: ${spec.key} retired`;
    }
    const name = String(spec.key).split('.').slice(1).join(' ').replace(/_/g, ' ');
    const saved = await by.ok('POST', '/rules', {
      rule_key: spec.key, client_id: clientId, kind: spec.kind ?? String(spec.key).split('.')[0], title: spec.title ?? name,
      applies_when: spec.applies_when ?? `The user asks for a ${name}.`, instruction: spec.text, ...(head ? { base_version: head.version } : {}),
    });
    return `add_rule: ${spec.key} version ${saved.rule.version}`;
  }
  throw new Error(`setup action ${kind} is not implemented in run.ts`);
}

// ---- One turn -------------------------------------------------------------------------------
interface TurnRun extends TurnTranscript { durationMs: number; tokens: Record<string, number>; models: Record<string, string>; failedRuns: string[]; checks: CheckResult[] }
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'waiting_human']);
const sumTokens = (a: Record<string, number>, b: Record<string, number> | undefined) => { for (const [k, v] of Object.entries(b ?? {})) if (typeof v === 'number') a[k] = (a[k] ?? 0) + v; };

async function runTurn(s: Session, convId: string, turn: Turn): Promise<Omit<TurnRun, 'checks'>> {
  // A conversation can disappear for this user mid-case (E16: access removed); the POST below records how.
  const seen = await s.req(`GET`, `/conversations/${convId}`);
  const before = seen.status === 200 ? seen.data : { lastSeq: 0 };
  const events: Ev[] = [];
  let wakeUp: () => void = () => {};
  const wake = () => wakeUp();
  const ctl = new AbortController();
  const reading = follow(s, convId, before.lastSeq, events, wake, ctl.signal);
  const t0 = performance.now();
  const body: Record<string, unknown> = { content: turn.say };
  if (turn.client) body.clientId = CLIENTS[turn.client].id;
  const sent = await s.req('POST', `/conversations/${convId}/messages`, body);
  const out: Omit<TurnRun, 'checks'> = { say: turn.say, messages: [], tools: [], durationMs: 0, tokens: {}, models: {}, failedRuns: [] };
  if (sent.status >= 300) {
    ctl.abort();
    out.messages = [{ agentId: null, content: `[HTTP ${sent.status}] ${JSON.stringify(sent.data)}` }];
    out.refusedAtDoor = true; out.durationMs = performance.now() - t0;
    return out;
  }
  const userMessageId: string = sent.data.userMessage?.id ?? sent.data.assistantMessage?.id;
  let conv = before;
  if (sent.data.cardId === null && sent.data.assistantMessage) {
    out.refusedAtDoor = true;
  } else {
    const deadline = Date.now() + Number(opt['turn-timeout']) * 1000;
    for (;;) {
      await new Promise<void>(r => { const t = setTimeout(r, 2500); wakeUp = () => { clearTimeout(t); setTimeout(r, 300); }; });
      conv = await s.ok('GET', `/conversations/${convId}`);
      const mine = (conv.tasks as any[]).filter(t => t.userMessageId === sent.data.userMessage?.id);
      if (!conv.activeRunId && mine.length && mine.every(t => TERMINAL.has(t.status))) break;
      if (Date.now() > deadline) { out.timedOut = true; break; }
    }
    await new Promise(r => setTimeout(r, 800)); // let the last frames drain
  }
  ctl.abort();
  await reading;
  out.durationMs = Math.round(performance.now() - t0);
  conv = await s.ok('GET', `/conversations/${convId}`);
  const msgs = conv.messages as any[];
  const at = msgs.findIndex(m => m.id === sent.data.userMessage?.id);
  out.messages = (sent.data.assistantMessage && out.refusedAtDoor ? [sent.data.assistantMessage] : msgs.slice(at + 1))
    .filter((m: any) => m.role === 'assistant').map((m: any) => ({ agentId: m.agentId, content: m.content }));
  const agentOf = new Map<string, string>();
  const byCall = new Map<string, ToolEvent>();
  for (const e of events) {
    const d = e.data ?? {};
    if (e.type === 'run.started') { agentOf.set(d.runId, d.agentId); if (d.model) out.models[d.agentId] = d.model; }
    else if (e.type === 'tool.started') { const t: ToolEvent = { name: d.name, input: d.input, agentId: agentOf.get(d.runId) ?? null }; out.tools.push(t); byCall.set(`${d.runId}:${d.toolCallId}`, t); }
    else if (e.type === 'tool.completed') { const t = byCall.get(`${d.runId}:${d.toolCallId}`); if (t) { t.isError = d.isError; t.outputPreview = d.outputPreview; } }
    else if (e.type === 'run.completed') sumTokens(out.tokens, d.tokens);
    else if (e.type === 'run.failed') out.failedRuns.push(`${agentOf.get(d.runId) ?? d.runId}: ${d.error ?? d.reason ?? 'failed'}`);
  }
  void userMessageId;
  return out;
}

// ---- One case run ---------------------------------------------------------------------------
let truthReport: ((args: Record<string, unknown>) => Promise<unknown>) | null = null;
async function truthFor(args: Record<string, unknown>[], map: Map<string, unknown>) {
  truthReport ??= (await import('./truth.ts')).truthReport;
  for (const a of args) {
    const k = truthKey(a);
    if (!map.has(k)) map.set(k, await truthReport(a).catch(e => ({ error: String((e as Error).message ?? e) })));
  }
}

interface CaseRun { rep: number; pass: boolean; failed: string[]; setupNotes?: string[]; durationMs: number; tokens: Record<string, number>; models: Record<string, string>; turns: TurnRun[]; error?: string }
async function runCase(c: Case, rep: number, today: string, truth: Map<string, unknown>): Promise<CaseRun> {
  const s = await session(c.actor);
  const res: CaseRun = { rep, pass: false, failed: [], setupNotes: [], durationMs: 0, tokens: {}, models: {}, turns: [] };
  const note = (n: string | void) => { if (n) { res.setupNotes!.push(n); console.log(`  ${c.id} r${rep} ${n}`); } };
  try {
    for (const a of c.setup ?? []) note(await act(a));
    let conv = await s.ok('POST', '/conversations', { title: `eval ${c.id} r${rep}` });
    for (const [i, turn] of c.turns.entries()) {
      for (const a of turn.before ?? []) note(await act(a));
      if (i > 0 && turn.new_conversation) conv = await s.ok('POST', '/conversations', { title: `eval ${c.id} r${rep} t${i + 1}` });
      const t = await runTurn(s, conv.id, turn);
      const graded = await gradeTurn(t, turn.checks ?? [], res.turns.flatMap(x => x.tools), today, truth);
      res.turns.push({ ...t, checks: graded });
      sumTokens(res.tokens, t.tokens); Object.assign(res.models, t.models);
      res.durationMs += t.durationMs;
      console.log(`  ${c.id} r${rep} t${i + 1}/${c.turns.length} ${Math.round(t.durationMs / 1000)}s ${graded.every(g => g.pass) ? 'ok' : 'FAIL ' + graded.filter(g => !g.pass).map(g => g.check).join(',')}`);
    }
  } catch (e) {
    res.error = (e as Error).message;
    res.failed.push('error: ' + res.error);
  } finally {
    for (const a of c.teardown ?? []) await act(a).then(note).catch(e => console.error(`  teardown ${c.id}: ${(e as Error).message}`));
  }
  return finish(res);
}

async function gradeTurn(t: TurnTranscript, checks: Check[], priorTools: ToolEvent[], today: string, truth: Map<string, unknown>): Promise<CheckResult[]> {
  const view = { ...t, priorTools };
  await truthFor(checks.flatMap(ch => truthRequests(ch, view, today)), truth);
  return [...baseChecks(view), ...checks.map(ch => grade(ch, view, truth, today))];
}
function finish(res: CaseRun): CaseRun {
  res.failed = res.turns.flatMap((t, i) => t.checks.filter(g => !g.pass).map(g => `t${i + 1}:${g.check}${g.detail ? ` (${g.detail})` : ''}`));
  if (res.error) res.failed.push('error: ' + res.error);
  res.pass = !res.failed.length;
  return res;
}
/** Grades a stored run again with the current case definition and graders. */
async function regrade(c: Case, res: CaseRun, today: string, truth: Map<string, unknown>): Promise<CaseRun> {
  for (const [i, t] of res.turns.entries()) {
    const { priorTools: _, ...plain } = t as TurnRun & { priorTools?: unknown };
    res.turns[i] = { ...plain, checks: await gradeTurn(plain, c.turns[i]?.checks ?? [], res.turns.slice(0, i).flatMap(x => x.tools), today, truth) } as TurnRun;
  }
  return finish(res);
}

// ---- Main -----------------------------------------------------------------------------------
async function featuresAvailable(): Promise<Set<string>> {
  const have = new Set((opt.features ?? '').split(',').filter(Boolean));
  // GET /agents no longer lists tools; Studio's agent view does (Owner only). Both are read so older builds still work.
  const owner = await session('owner');
  const agents = JSON.stringify([(await owner.req('GET', '/agents')).data,
    ...await Promise.all(['mother', 'account_analyst'].map(async id => (await owner.req('GET', `/studio/agents/${id}`)).data))]);
  for (const t of ['ask_specialist', 'propose_learning', 'conversation_history', 'query_data', 'describe_data']) if (agents.includes(`"${t}"`)) have.add('tool:' + t);
  return have;
}

const filterNotes = (r: CaseRun) => r.turns.flatMap((t, i) => t.checks.filter(c => c.detail.includes("using the model's filters")).map(c => `t${i + 1}:${c.check} ${c.detail}`));
const strict = (r: CaseRun) => r.pass && filterNotes(r).length === 0;
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)]! : 0; };

async function main() {
  const regrading = !!opt.regrade;
  const health = regrading || await fetch(new URL('/api/health', BASE)).then(r => r.ok, () => false);
  if (!health) throw new Error(`No runtime answering at ${BASE.origin}. Start the eval stack first (README.md).`);
  const sources = (regrading ? opt.regrade! : opt.reuse ?? '').split(',').filter(Boolean);
  const sourceSummary = regrading && existsSync(join(resolve(HERE, sources[0]!), 'summary.json'))
    ? JSON.parse(readFileSync(join(resolve(HERE, sources[0]!), 'summary.json'), 'utf8')) : null;
  // The fixture is relative to its build day; regrading keeps the day the transcripts were taken.
  const today = sourceSummary?.fixtureToday ?? isoDay(new Date());
  const pick = opt.cases ? new Set(opt.cases.split(',')) : null;
  const cases = loadCases().filter(c => !pick || pick.has(c.id));
  const features = regrading ? new Set<string>((opt.features ?? '').split(',').filter(Boolean)) : await featuresAvailable();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = join(HERE, 'results', stamp);
  mkdirSync(outDir, { recursive: true });
  const truth = new Map<string, unknown>();
  const results = new Map<string, CaseRun[]>();
  const skipped = new Map<string, string>();
  const jobs: { c: Case; rep: number }[] = [];
  for (const dir of sources) {
    for (const f of readdirSync(resolve(HERE, dir)).filter(f => /^E\d+\.r\d+\.json$/.test(f))) {
      const stored = JSON.parse(readFileSync(join(resolve(HERE, dir), f), 'utf8')) as { run: CaseRun; reusedFrom?: string };
      const c = cases.find(x => x.id === f.split('.')[0]);
      if (!c) continue;
      const r = await regrade(c, stored.run, today, truth);
      results.set(c.id, [...(results.get(c.id) ?? []), r]);
      writeFileSync(join(outDir, f), JSON.stringify({ case: c, run: r, reusedFrom: stored.reusedFrom ?? dir }, null, 2));
    }
  }
  for (const c of cases) {
    const missing = (c.requires ?? []).filter(r => !features.has(r));
    if (missing.length) { skipped.set(c.id, `needs ${missing.join(', ')}, which this build does not have`); continue; }
    const n = regrading ? 0 : opt.repeats ? Number(opt.repeats) : c.repeats;
    for (let rep = (results.get(c.id)?.length ?? 0) + 1; rep <= n; rep++) jobs.push({ c, rep });
  }
  const t0 = Date.now();
  const run = async ({ c, rep }: { c: Case; rep: number }) => {
    console.log(`▶ ${c.id} r${rep} (${c.actor}) ${c.title}`);
    const r = await runCase(c, rep, today, truth);
    writeFileSync(join(outDir, `${c.id}.r${rep}.json`), JSON.stringify({ case: c, run: r }, null, 2));
    results.set(c.id, [...(results.get(c.id) ?? []), r]);
    console.log(`${r.pass ? '✓' : '✗'} ${c.id} r${rep} ${Math.round(r.durationMs / 1000)}s${r.failed.length ? ' — ' + r.failed.join('; ') : ''}`);
  };
  const shared = jobs.filter(j => !j.c.exclusive), alone = jobs.filter(j => j.c.exclusive);
  const width = Math.max(1, Number(opt.concurrency));
  await Promise.all(Array.from({ length: width }, async () => { for (let j; (j = shared.shift());) await run(j); }));
  for (const j of alone) await run(j);
  const elapsedMs = sourceSummary?.elapsedMs ?? Date.now() - t0;

  const summary = {
    label: opt.label || sourceSummary?.label || null,
    ranAt: sourceSummary?.ranAt ?? new Date().toISOString(),
    base: BASE.origin,
    fixtureToday: today,
    elapsedMs,
    caseRuns: [...results.values()].flat().length,
    reused: sourceSummary?.reused ?? sources,
    regradedFrom: regrading ? sources[0] : undefined,
    passed: [...results.values()].flat().filter(r => r.pass).length,
    // Strict: also fails runs whose figures matched only the model's own report filters (see README).
    passedStrict: [...results.values()].flat().filter(strict).length,
    medianTurnMs: median([...results.values()].flat().flatMap(r => r.turns.map(t => t.durationMs))),
    tokens: [...results.values()].flat().reduce((a, r) => (sumTokens(a, r.tokens), a), {} as Record<string, number>),
    cases: cases.map(c => {
      const runs = results.get(c.id) ?? [];
      return skipped.has(c.id)
        ? { id: c.id, title: c.title, actor: c.actor, applicable: false, reason: skipped.get(c.id) }
        : { id: c.id, title: c.title, actor: c.actor, applicable: true, passed: runs.filter(r => r.pass).length, passedStrict: runs.filter(strict).length, runs: runs.length,
            runs_detail: runs.sort((a, b) => a.rep - b.rep).map(r => ({ rep: r.rep, pass: r.pass, passStrict: strict(r), failed: r.failed, ...(r.setupNotes?.length ? { setupNotes: r.setupNotes } : {}), modelFilters: filterNotes(r), durationMs: r.durationMs,
              tokens: r.tokens, models: r.models, turnMs: r.turns.map(t => t.durationMs), tools: r.turns.map(t => t.tools.map(x => `${x.agentId ?? '?'}:${x.name}${x.isError ? '!' : ''}`)) })) };
    }),
  };
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  if (opt.out) {
    // A named summary beside baseline.json (for example results-intelligence.json); never baseline.json itself.
    if (/(^|\/)baseline\.json$/.test(opt.out)) throw new Error('Use --baseline to write baseline.json.');
    writeFileSync(resolve(HERE, opt.out), JSON.stringify(summary, null, 2) + '\n');
  }
  if (opt.baseline) {
    const path = join(HERE, 'baseline.json');
    const prev = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    writeFileSync(path, JSON.stringify({ ...prev, ...summary, hermesChecks: prev.hermesChecks }, null, 2) + '\n');
  }
  console.log(`\n${summary.passed}/${summary.caseRuns} case-runs passed (${summary.passedStrict} strict) in ${Math.round(elapsedMs / 60000)} min; results in ${resolve(outDir)}`);
  for (const c of summary.cases) console.log(`${c.id.padEnd(4)} ${'applicable' in c && c.applicable ? `${(c as any).passed}/${(c as any).runs} (strict ${(c as any).passedStrict})` : 'n/a'}  ${c.title}`);
  process.exit(0);
}

await main();
