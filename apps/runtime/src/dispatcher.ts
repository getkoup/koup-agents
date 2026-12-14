import { artifactAtDispatch, saveArtifact } from './artifacts.ts';
import { resolvedPeriod } from './report-events.ts';
import { nextMessageTime, repeatable } from './chat-tasks.ts';
import { sessionForRun } from './chat-session.ts';
// Card dispatcher (SPEC 8.3): claim with leases, two concurrency pools, heartbeat, sweep, kill switch.
import { hostname } from 'node:os';
import { matchingToolCalls, type StreamEvent } from '@koup-agents/contracts';
import { cardEvent, descendantsSettled, loadCard } from './cards.ts';
import type { Config } from './config.ts';
import { db, issueRunToken, revokeRunToken, type Q, type Tx } from './db.ts';
import { emitRunEvent } from './events.ts';
import { SafetyGate } from './gate/gate.ts';
import { publish, subscribe, TOPIC } from './hub.ts';
import { buildSystemPrompt } from './prompt/assemble.ts';
import { buildContextPack } from './context/pack.ts';
import { borrowed, finishDelegated, isDelegated, lenders, runLimits } from './delegation.ts';
import { clientPreference } from './preferences.ts';
import { chatCoaching } from './coaching.ts';
import { reportingSession } from './chat-reporting-rules.ts';
import { workflowSession } from './chat-workflow.ts';
import type { HermesEvent, Runner, RunnerHandle, RunnerResult } from './runner/types.ts';
import { getDataAsOf, isKillSwitchOn } from './settings.ts';
import { HttpError, log, scrub, type Row } from './util.ts';

interface Active {
  cardId: string; interactive: boolean; code: boolean; handle: RunnerHandle | null; cancelReason: 'user' | 'kill_switch' | 'lease_lost' | null;
  /** Delegated child running on this parent's interactive slot (slot lending, build plan 3.5). */
  lentBy?: string | null;
}

const OWNER = `${hostname()}:${process.pid}`;
const MAX_MESSAGE = 20_000;

export class Dispatcher {
  private active = new Map<string, Active>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private unsub: (() => void)[] = [];
  private ticking = false;
  private stopped = true;
  private lastSweep = 0;
  private killWasOn = false;

  constructor(private cfg: Config, private runner: Runner, readonly gate: SafetyGate) {}

  get running(): number { return this.active.size; }
  runningCounts(): { interactive: number; background: number } {
    let interactive = 0, background = 0;
    // A parent whose slot a delegated child is using is not counted twice.
    const lending = borrowed(this.active.values());
    for (const a of this.active.values()) { if (a.code || lending.has(a.cardId)) continue; if (a.interactive) interactive++; else background++; }
    return { interactive, background };
  }

  start(): void {
    this.stopped = false;
    void this.releaseOrphans();
    this.timers.push(setInterval(() => void this.tick(), 1000));
    this.unsub.push(subscribe(TOPIC.card, () => void this.tick()));
    this.unsub.push(subscribe(TOPIC.kill, () => void this.tick()));
    void this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const t of this.timers) clearInterval(t);
    for (const u of this.unsub) u();
    this.timers = []; this.unsub = [];
    for (const a of this.active.values()) a.handle?.cancel('kill_switch');
    await Promise.race([Promise.all([...this.active.values()].map((a) => a.handle?.result.catch(() => undefined))), new Promise((r) => setTimeout(r, 8000))]);
  }

  /** On startup: cards leased by a dead process of this host go back to the queue at once instead of waiting for the lease to expire. */
  private async releaseOrphans(): Promise<void> {
    const q = db();
    const rows = await q`select id, lease_owner from app.card where status in ('running','waiting_child') and lease_owner is not null and lease_owner like ${hostname() + ':%'} and lease_owner <> ${OWNER}`;
    for (const r of rows) {
      const pid = Number(String(r.lease_owner).split(':').pop());
      let alive = false;
      try { process.kill(pid, 0); alive = true; } catch { alive = false; }
      if (!alive) await this.expireLease(r.id, 'owner process is gone',r.lease_owner);
    }
  }

  // ---- loop -----------------------------------------------------------------------------------------------------------

  async tick(): Promise<void> {
    if (this.ticking || this.stopped) return;
    this.ticking = true;
    try {
      const q = db();
      const kill = await isKillSwitchOn(q);
      if (kill) {
        if (!this.killWasOn || this.active.size > 0) for (const a of this.active.values()) if (!a.cancelReason) { a.cancelReason = 'kill_switch'; a.handle?.cancel('kill_switch'); }
        this.killWasOn = true;
      } else {
        this.killWasOn = false;
        await this.fill();
      }
      if (Date.now() - this.lastSweep > 10_000) { this.lastSweep = Date.now(); await this.sweep(); }
    } catch (e) {
      log('dispatcher', `tick failed: ${(e as Error).message}`);
    } finally { this.ticking = false; }
  }

  private async fill(): Promise<void> {
    // Code cards first: in-process, no cap.
    for (let i = 0; i < 20; i++) {
      const c = (await this.claim(false, ['code'])) ?? (await this.claim(true, ['code']));
      if (!c) break;
      this.launch(c, true);
    }
    // Slot lending: a delegated child of a coordinator running here starts on its parent's slot, even when the
    // interactive pool is full. Otherwise two chats waiting in ask_specialist would hold both slots forever.
    for (let i = 0; i < 20; i++) {
      const parents = lenders(this.active.values());
      if (!parents.length) break;
      const c = await this.claim(true, ['ai'], parents);
      if (!c) break;
      this.launch(c, false);
    }
    for (let i = 0; i < 20; i++) {
      if (this.runningCounts().interactive >= this.cfg.maxInteractive) break;
      const c = await this.claim(true, ['ai']);
      if (!c) break;
      this.launch(c, false);
    }
    for (let i = 0; i < 20; i++) {
      if (this.runningCounts().background >= this.cfg.maxParallel) break;
      const c = await this.claim(false, ['ai']);
      if (!c) break;
      this.launch(c, false);
    }
  }

  /** `lendTo`: claim only a delegated child of one of these running cards (slot lending). */
  private async claim(interactive: boolean, kinds: string[], lendTo?: string[]): Promise<Row | null> {
    const q = db();
    const [r] = await q`
      update app.card c set status = 'running', lease_owner = ${OWNER}, lease_expires_at = now() + make_interval(secs => ${this.cfg.leaseSeconds}),
             attempts = c.attempts + 1, started_at = coalesce(c.started_at, now()), updated_at = now()
      where c.id = (
        select k.id from app.card k join app.agent a on a.id = k.agent_id
        where k.status = 'queued' and k.interactive = ${interactive} and a.kind = any (${kinds}::app.agent_kind[]) and a.enabled and k.kind <> 'human_task' and app_private.card_access_ok(k)
          and (k.not_before is null or k.not_before <= now())
          ${lendTo ? q`and k.input->>'delegated'='true' and k.parent_card_id = any(${lendTo}::uuid[])` : q``}
          -- A routed specialist belongs to the same turn as its parent, even when
          -- a later question arrived before the specialist was created.
          and (k.conversation_id is null or (not k.interactive and k.kind<>'handoff') or not exists (
            select from app.card prior
            join app.card root on root.id=coalesce(prior.root_card_id,prior.id)
            join app.card current_root on current_root.id=coalesce(k.root_card_id,k.id)
            where prior.conversation_id=k.conversation_id and (prior.interactive or prior.kind='handoff')
              and (prior.status in ('queued','running') or (prior.status='waiting_child' and prior.lease_owner is not null))
              and ((root.created_at,root.id)<(current_root.created_at,current_root.id)
                or (root.id=current_root.id and prior.agent_id=k.agent_id and (prior.created_at,prior.id)<(k.created_at,k.id)))
          ))
        order by k.priority, k.created_at, k.id
        for update of k skip locked limit 1)
      returning c.*`;
    if (r) await cardEvent(q, r.id, 'claimed', 'system', OWNER, { attempt: r.attempts });
    return r ?? null;
  }

  private launch(card: Row, code: boolean): void {
    // A delegated child borrows its running parent's slot unless that parent already lends it to another child.
    const parent = !code && isDelegated(card) ? String(card.parent_card_id) : null;
    const lentBy = parent && lenders(this.active.values()).includes(parent) ? parent : null;
    const a: Active = { cardId: card.id, interactive: card.interactive, code, handle: null, cancelReason: null, lentBy };
    this.active.set(card.id, a);
    publish(TOPIC.card);
    const p = code ? this.executeCode(card) : this.executeAi(card, a);
    void p.catch((e) => log('dispatcher', `execute crashed for ${card.id}: ${(e as Error).message}`))
      .finally(() => { this.active.delete(card.id); void this.settleWaiting().catch(() => undefined).finally(() => { publish(TOPIC.card); void this.tick(); }); });
  }

  // ---- execution ------------------------------------------------------------------------------------------------------

  private async executeCode(card: Row): Promise<void> {
    try {
      if (card.agent_id === 'safety_check' && card.kind === 'change_proposal') await this.gate.processProposal(card);
      else await this.gate.finishCard(card.id, 'failed', { error: `no code handler for ${card.kind}` });
    } catch (e) {
      log('gate', `proposal ${card.id} failed: ${(e as Error).message}`);
      await this.failOrRetry(card, `gate error: ${(e as Error).message}`);
    }
  }

  private async executeAi(card: Row, act: Active): Promise<void> {
    const q = db();
    const [agent] = await q`select a.*, coalesce(t.hermes_profile,a.hermes_profile) as profile
      from app.agent a left join app.agent t on t.id=a.template_agent_id where a.id=${card.agent_id}`;
    if (agent) agent.hermes_profile = agent.profile;
    if (!agent?.hermes_profile || !agent.model) { await this.failOrRetry(card, 'agent has no Hermes profile or model', true); return; }

    const [root] = card.root_card_id && card.conversation_id
      ? await q`select input,client_id,client_scope from app.card where id=${card.root_card_id}
          and conversation_id=${card.conversation_id} and acting_user_id=${card.acting_user_id}` : [];
    try {
      const text = await artifactAtDispatch(q,card,root);
      if (text) card = { ...card, input: { ...card.input, text } };
    } catch (error) {
      log('dispatcher','Could not verify the selected artifact', {cardId:card.id, error:error instanceof Error ? error.name : 'unknown'});
      await this.failOrRetry(card,'Cannot verify the selected artifact. Reopen it and check your access.',true);
      return;
    }
    let preference;
    let coaching;
    try {
      preference = await clientPreference(q, card);
      coaching = await chatCoaching(q, card);
    } catch (error) {
      if (!(error instanceof HttpError)) {
        log('dispatcher','Could not verify chat preferences or correction', {cardId:card.id, error:error instanceof Error ? error.name : 'unknown'});
      }
      await this.failOrRetry(card, error instanceof HttpError ? error.message : 'Cannot verify the chat preferences or selected answer. Try again.', true);
      return;
    }
    const artifact = !!(card.input?.artifact || root?.input?.artifact);
    // Approved reporting defaults are part of the session identity. If they
    // cannot be read, retry later instead of answering or resuming without them.
    let reporting;
    try {
      reporting = await reportingSession(q, card, artifact);
    } catch (error) {
      log('dispatcher','Could not verify reporting defaults', {cardId:card.id, error:error instanceof Error ? error.name : 'unknown'});
      await this.failOrRetry(card, 'Cannot verify the reporting defaults. Try again.');
      return;
    }
    // An approved Owner workflow is resolved fresh for every dispatch from the
    // stored question, route and grants. Never log the question or the steps.
    let workflow;
    try {
      workflow = await workflowSession(q, card, artifact);
    } catch (error) {
      log('dispatcher','Could not verify chat workflows', {cardId:card.id, error:error instanceof Error ? error.name : 'unknown'});
      await this.failOrRetry(card, 'Cannot verify the chat workflows. Try again.');
      return;
    }
    const { user:u, fingerprint, pendingKey, chatSession, followup, recovery, resume, isolated } = await sessionForRun(
      q, card, agent.config_version, {
        preferenceVersion: preference?.version, correctionId: coaching?.correctionId, revise: !!coaching?.revise, reporting, workflow,
      });
    const team = card.agent_id === 'mother' ? await q`select id,name,app_private.agent_level(${card.acting_user_id},id) as level
        from app.agent where kind='ai' and id<>'mother' and app_private.agent_level(${card.acting_user_id},id)>0 order by sort` : [];
    // Conversation context (build plan 3.4, W2). Read before the run is registered so a failure retries cleanly.
    let pack;
    try {
      pack = await buildContextPack(q, card, agent.id);
    } catch (error) {
      log('dispatcher','Could not build the conversation context', {cardId:card.id, error:error instanceof Error ? error.name : 'unknown'});
      await this.failOrRetry(card, 'Cannot verify the conversation history. Try again.');
      return;
    }
    const saveSession = async (id: string, key: string, sql: Q = q) => {
      // Never save an isolated workflow as a checkpoint or a reusable session.
      if (isolated) return;
      await sql`insert into app.agent_session (conversation_id,agent_id,hermes_session_id,access_fingerprint)
        select ${card.conversation_id},${card.agent_id},${id},${key} from app.card
        where id=${card.id} and lease_owner=${OWNER} and attempts=${card.attempts}
        on conflict (conversation_id,agent_id) do update set hermes_session_id=excluded.hermes_session_id,
          access_fingerprint=excluded.access_fingerprint,updated_at=now()`;
    };
    // Per-agent timeout and Hermes --run-budget (build plan 3.5, W3). Today: unchanged timeout, no budget.
    const { timeoutMs, runBudgetSeconds } = runLimits(this.cfg, agent);
    // Stop can cancel the claimed card before launch registers a local handle.
    // Either Mira or the Analyst can take the next question, even after a
    // direct ask. Neither prior session saw this isolated turn. Retire just
    // their pointers in this chat atomically with a successful registration,
    // before a Stop or failed attempt can leave a stale session resumable.
    const [run] = await q`with registered as (
      insert into app.run (card_id, agent_id, hermes_profile, model, reasoning_effort, resumed, status, started_at)
        select ${card.id}, ${agent.id}, ${agent.hermes_profile}, ${agent.model}, ${agent.reasoning_effort}, ${resume !== null}, 'starting',clock_timestamp()
        where not ${chatSession} or exists (select from app.card where id=${card.id} and status='running'
          and lease_owner=${OWNER} and attempts=${card.attempts}) returning id
    ), retired as (
      delete from app.agent_session using registered
      where ${isolated} and conversation_id=${card.conversation_id}
        and agent_id in ('mother','account_analyst')
    ) select id from registered`;
    if (!run) return;
    const runId: string = run!.id;
    const ctxIds = { runId, cardId: card.id as string, conversationId: (card.conversation_id ?? null) as string | null };

    // The provider can fail before its first system frame. Register the run
    // before starting it so the terminal event always has an Activity entry.
    await emitRunEvent(q,{ type:'run.started',runId,cardId:card.id,userMessageId:card.input?.messageId ?? root?.input?.messageId,
      resuming:recovery?.resumed ?? false,agentId:agent.id,agentName:agent.name,model:agent.model },ctxIds);

    // Prompt (build plan 3.3, W4). `systemPrompt.text` goes to HERMES_EPHEMERAL_SYSTEM_PROMPT, `stdin` to Hermes's stdin.
    const [cl] = card.client_id ? await q`select name, ordinal from app.client_roster where client_id = ${card.client_id}` : [null];
    const delegated = card.input?.delegated === true ? { fromAgentId: String(card.input?.from_agent ?? 'mother'), question: String(card.input?.text ?? '') } : undefined;
    const systemPrompt = await buildSystemPrompt(q, {
      agent: { id: agent.id, name: agent.name, template_agent_id: agent.template_agent_id ?? null },
      role: agent.id === 'mother' ? 'coordinator' : 'specialist',
      user: { id: card.acting_user_id, name: u?.display_name ?? 'unknown', role: u?.role ?? 'unknown',
        persona: { name: u?.persona_name ?? '', style: u?.persona_style ?? '', instructions: u?.persona_instructions ?? '' } },
      clientPreference: preference?.instructions,
      scope: { activeClientId: card.client_id ?? undefined, clients: cl ? [{ id: card.client_id, name: cl.name, timezone: this.cfg.timezone }] : [] },
      tools: [],
      specialists: team.map(a => ({ id: String(a.id), name: String(a.name), purpose: '' })),
      delegated,
      card: { kind: card.kind, brief: card.input?.brief, data: card.input?.data },
      now: { iso: new Date().toISOString(), timezone: this.cfg.timezone },
      legacy: { card, ctx: { clientName: cl?.name ?? null, clientOrdinal: cl ? Number(cl.ordinal) : null, actingName: u?.display_name ?? 'unknown', actingRole: u?.role ?? 'unknown', dataAsOf: await getDataAsOf(q),
        replyMode: chatSession ? (artifact ? 'artifact' : 'chat') : undefined,
        recovery, reporting: reporting?.guidance, workflow: workflow?.guidance,
        instructions: agent.instructions, specialist: agent.name, coaching, ...followup,
        persona: { name: u.persona_name, style: u.persona_style, instructions: u.persona_instructions, clientInstructions: preference?.instructions },
        team: team.map(a => `${a.id} (${a.name}, ${a.level === 2 ? 'ask and assign' : 'ask'})`),
      } },
    });
    const prompt = systemPrompt.stdin;

    // Serialized, ordered event writer with text-delta coalescing.
    let chain: Promise<unknown> = Promise.resolve();
    let textBuf = '';
    let textTimer: ReturnType<typeof setTimeout> | null = null;
    const enqueue = (fn: () => Promise<unknown>) => { chain = chain.then(fn).catch((e) => log('events', `write failed: ${(e as Error).message}`)); };
    const emit = (ev: StreamEvent) => enqueue(() => emitRunEvent(db(), ev, ctxIds));
    const flushText = () => {
      if (textTimer) { clearTimeout(textTimer); textTimer = null; }
      if (textBuf) { const t = textBuf; textBuf = ''; emit({ type: 'text.delta', runId, text: t }); }
    };
    let started = false;
    let sessionId: string | null = resume;
    // Approval can change between turns. A mixed answer's official report may
    // still be authorized when its named calculation is stale. Keep only the
    // rechecked references for later turns, never the session with that result.
    let namedCalculation = followup?.recentReports?.some(r => r.name === 'calculation') ?? false;
    const pendingTools: { toolCallId: string; name: string; input: unknown; ambiguous: boolean }[] = [];
    let toolNumber = 0;

    const onEvent = (e: HermesEvent) => {
      switch (e.type) {
        case 'system':
          if (e.session_id) sessionId = e.session_id;
          if (!started) {
            started = true;
            enqueue(() => db()`update app.run set status = 'running', hermes_session_id = ${sessionId} where id = ${runId}`);
            if (chatSession && sessionId) {
              const checkpoint = sessionId;
              enqueue(() => saveSession(checkpoint, pendingKey));
            }
          }
          break;
        case 'text':
          textBuf += scrub(e.text);
          if (!textTimer) textTimer = setTimeout(flushText, 120);
          break;
        case 'tool_use': {
          flushText();
          const name = e.name.replace(/^mcp(?:__koup__|_koup_)/, '');
          if (name === 'report' && e.input && typeof e.input === 'object' &&
              'name' in e.input && e.input.name === 'calculation') namedCalculation = true;
          const toolCallId = e.tool_call_id || `local-${++toolNumber}`;
          pendingTools.push({ toolCallId, name, input: e.input, ambiguous: false });
          emit({ type: 'tool.started', runId, toolCallId, name, input: e.input ?? null });
          break;
        }
        case 'tool_result': {
          flushText();
          const name = e.name.replace(/^mcp(?:__koup__|_koup_)/, '');
          const matches = matchingToolCalls(pendingTools, name, e.tool_call_id);
          // Mark the whole overlapping group unsafe, including later completions.
          if (matches.length > 1) for (const call of matches) call.ambiguous = true;
          const pending = matches[0];
          if (pending) pendingTools.splice(pendingTools.indexOf(pending), 1);
          const toolCallId = pending?.toolCallId ?? e.tool_call_id ?? null;
          const out = typeof e.output === 'string' ? e.output : JSON.stringify(e.output ?? '');
          const reportName = name === 'report' && pending?.input && typeof pending.input === 'object' &&
            'name' in pending.input ? pending.input.name : undefined;
          const booking = name === 'booking_counts' || reportName === 'booking_counts';
          // A review records both windows and its clock from the full result, before truncation.
          const period = (name === 'report' || booking) && !e.is_error && pending && !pending.ambiguous
            ? resolvedPeriod(out, reportName === 'performance_review' ? 'review' : booking) : undefined;
          emit({ type: 'tool.completed', runId, toolCallId, name, ...(period ? { reportPeriod: period } : {}),
            ...(pending?.ambiguous ? { ambiguous: true } : {}), isError: !!e.is_error, durationMs: e.duration_ms ?? 0, outputPreview: scrub(out).slice(0, 500) });
          if ((name === 'route_to_agent' || name === 'handoff') && !e.is_error && pending && !pending.ambiguous) {
            const routed = parseRoute(out);
            const args = pending?.input as Row | undefined;
            const to = routed?.status === 'routed' ? String(name === 'handoff' ? args?.to_agent ?? '' : args?.agent_id ?? '') : '';
            if (routed && to) emit({ type: 'route', runId, fromAgentId: agent.id, toAgentId: to as never, cardId: routed.card_id });
          }
          // ask_specialist (build plan 3.5): an answered call is part of Mira's own reply, so it is not a route. A
          // pending call is: the specialist posts its answer to the chat later, exactly like a routed question.
          if (name === 'ask_specialist' && !e.is_error && pending && !pending.ambiguous) {
            const asked = parseRoute(out);
            const to = String((pending.input as Row | undefined)?.agent_id ?? '');
            if (asked?.status === 'pending' && to) emit({ type: 'route', runId, fromAgentId: agent.id, toAgentId: to as never, cardId: asked.card_id });
          }
          break;
        }
        default: break;
      }
    };

    // Token + process.
    const token = await q.begin((tx) => issueRunToken(tx, {
      runId, cardId: card.id, agentId: agent.id, userId: card.acting_user_id, clientScope: card.client_scope ?? null,
      conversationId: card.conversation_id ?? null, ttlSeconds: Math.ceil(timeoutMs / 1000) + 120,
    }));

    // A handoff or proposal moves the card to waiting_child while this run is still alive; keep the lease in both states.
    const heartbeat = setInterval(() => {
      void db()`update app.card set lease_expires_at = now() + make_interval(secs => ${this.cfg.leaseSeconds}) where id = ${card.id} and lease_owner = ${OWNER} and status in ('running', 'waiting_child') returning id`
        .then(async (rows) => {
          if (rows.length === 0 && !act.cancelReason) {
            act.cancelReason = 'lease_lost';
            act.handle?.cancel('lease_lost');
            await cardEvent(db(), card.id, 'lease_lost', 'system', OWNER, { runId });
          }
        }).catch(() => undefined);
    }, 30_000);

    let result: RunnerResult;
    try {
      const handle = this.runner.start({
        runId, profile: agent.hermes_profile, model: agent.model, reasoning: agent.reasoning_effort ?? null, maxTurns: Number(agent.max_turns),
        prompt, systemPrompt: systemPrompt.text, prefillMessages: pack.messages, resumeSessionId: resume, token, timeoutMs, runBudgetSeconds,
      }, onEvent);
      act.handle = handle;
      if (act.cancelReason) handle.cancel(act.cancelReason);
      await q`update app.run set pid = ${handle.pid} where id = ${runId}`.catch(() => undefined);
      result = await handle.result;
    } catch (e) {
      result = { status: 'failed', exitCode: null, text: '', tokens: null, durationMs: 0, sessionId, error: `runner crashed: ${(e as Error).message}` };
    } finally {
      clearInterval(heartbeat);
    }
    flushText();
    await chain;
    if (result.sessionId) sessionId = result.sessionId;

    // Revoke independently so a rolled-back reply cannot revive the token.
    await q.begin((tx) => revokeRunToken(tx, runId)).catch((e) => log('runner', `revoke failed: ${(e as Error).message}`));
    const closeRun = async (sql: Q) => {
      await sql`update app.run set status = ${result.status}, exit_code = ${result.exitCode}, tokens = ${result.tokens ? sql.json(result.tokens as never) : null},
        duration_ms = ${Math.round(result.durationMs)}, error = ${result.error ? scrub(result.error).slice(0, 1000) : null}, hermes_session_id = ${sessionId}, finished_at = now() where id = ${runId}`;
      if (!chatSession || !sessionId) return;
      if (result.status === 'failed' && resume && /session.{0,60}(?:not found|does not exist|unknown|invalid)|(?:unknown|invalid|no such) session/i.test(result.error ?? '')) {
        await sql`delete from app.agent_session where conversation_id=${card.conversation_id} and agent_id=${card.agent_id}
          and hermes_session_id=${resume} and access_fingerprint in (${fingerprint},${pendingKey})`;
      } else if (result.status === 'succeeded' || !started && result.sessionId) {
        await saveSession(sessionId, result.status === 'succeeded' && !namedCalculation ? fingerprint : pendingKey, sql);
      }
    };

    // Commit a successful chat run, reusable session and reply together. A
    // user Stop during any of those writes rolls all three back before events.
    if (chatSession && result.status === 'succeeded' && !['review', 'change_proposal'].includes(card.kind)) {
      if (act.cancelReason !== 'user') {
        const stopped = new Error('Chat stopped before delivery');
        try {
          await this.finish(card, agent, runId, ctxIds.conversationId, result, act, artifact, async tx => {
            // Stop without a local handle records cancellation on the card.
            const [current] = await tx`select status from app.card where id=${card.id} for no key update`;
            if (current?.status === 'cancelled') {
              act.cancelReason = 'user';
              throw stopped;
            }
            await closeRun(tx);
            if (act.cancelReason === 'user') throw stopped;
          });
          return;
        } catch (error) {
          if (error !== stopped) throw error;
        }
      }
      result = { ...result, status: 'cancelled', error: 'cancelled (user)' };
    }

    await closeRun(q);
    await this.finish(card, agent, runId, ctxIds.conversationId, result, act, artifact);
  }

  private async finish(card: Row, agent: Row, runId: string, conversationId: string | null, result: RunnerResult, act: Active, artifact: boolean,
    commitChatRun?: (tx: Tx) => Promise<void>): Promise<void> {
    const q = db();
    const ctx = { runId, cardId: card.id as string, conversationId };

    if (result.status === 'succeeded') {
      const text = scrub(result.text ?? '').slice(0, MAX_MESSAGE);
      let messageId: string | null = null;
      let artifactSaved: boolean | undefined;
      if (conversationId && !['review', 'change_proposal'].includes(card.kind)) {
        const [m] = await q.begin(async tx => {
          // Take the same row lock as chat submissions before choosing the reply time.
          await tx`update app.conversation set updated_at = now() where id = ${conversationId}`;
          // A delegated specialist answer is stored as an internal message by W3 and is not a chat bubble.
          const internal = await finishDelegated(tx, card, text, { agentId: agent.id, runId, conversationId });
          const rows: Row[] = internal ? [] : await tx`insert into app.message (conversation_id, role, agent_id, run_id, card_id, content, created_at)
            values (${conversationId}, 'assistant', ${agent.id}, ${runId}, ${card.id}, ${text || '(no answer)'},
              ${nextMessageTime(tx,conversationId)}) returning *`;
          await commitChatRun?.(tx);
          return rows;
        });
        messageId = m?.id ?? null;
        if (m && artifact && !act.cancelReason) {
          try {
            artifactSaved = await q.begin(tx => saveArtifact(tx,card.acting_user_id,conversationId,m!.id));
          } catch (error) {
            // A save failure must never retry the agent or strand the delivered answer.
            artifactSaved = false;
            log('artifacts', 'Could not save answer', { messageId, error: error instanceof Error ? error.name : 'unknown' });
          }
        }
        if (m) {
          const { mapMessage } = await import('./mappers.ts');
          await emitRunEvent(q, { type: 'message.created', message: mapMessage(m) }, ctx);
        }
      }
      await emitRunEvent(q, { type: 'run.completed', runId, messageId, artifactSaved, tokens: result.tokens, durationMs: Math.round(result.durationMs) }, ctx);
      // Persist the text. A card that handed off keeps waiting for its children.
      await q`update app.card set output = coalesce(output, '{}'::jsonb) || ${q.json({ text } as never)}, updated_at = now() where id = ${card.id}`;
      const settled = await descendantsSettled(q, card.id);
      const next = settled ? 'done' : 'waiting_child';
      const [u] = await q`update app.card set status = ${next}, last_error = null, not_before = null, lease_owner = null, lease_expires_at = null, progress = null,
                                 finished_at = ${settled ? q`now()` : null}, updated_at = now()
                          where id = ${card.id} and status in ('running', 'waiting_child') and lease_owner = ${OWNER} returning id`;
      if (u) await cardEvent(q, card.id, 'status', 'agent', agent.id, { to: next, runId });
      else await cardEvent(q, card.id, 'output', 'agent', agent.id, { runId, note: 'card changed state during the run' });
      publish(TOPIC.card);
      return;
    }

    const err = result.error ?? 'run failed';
    await emitRunEvent(q, { type: 'run.failed', runId, error: scrub(err).slice(0, 500) }, ctx);

    if ((act.cancelReason as string | null) === 'lease_lost') return; // someone else owns the card now
    // Stop targets the entire chat turn, including a coordinator that is
    // still running after routing. Never settle that parent as a success.
    const stoppedChat = result.status === 'cancelled' && act.cancelReason === 'user' &&
      !!conversationId && (card.interactive || card.kind === 'handoff');
    if (stoppedChat) {
      const [cancelled] = await q`update app.card set status='cancelled',lease_owner=null,lease_expires_at=null,
        finished_at=now(),progress=null,updated_at=now()
        where id=${card.id} and status in ('running','waiting_child') and lease_owner=${OWNER} and attempts=${card.attempts} returning id`;
      if (cancelled) await cardEvent(q, card.id, 'status', 'user', null, { to: 'cancelled' });
      publish(TOPIC.card); return;
    }
    // A handoff may already have moved the parent out of 'running'. Never
    // reissue that handoff or leave a stale lease blocking later questions.
    const [handedOff] = await q`update app.card set lease_owner=null,lease_expires_at=null,updated_at=now()
      where id=${card.id} and status='waiting_child' and lease_owner=${OWNER} returning id`;
    if (handedOff) { publish(TOPIC.card); return; }
    if (result.status === 'cancelled' && act.cancelReason === 'kill_switch' &&
        (!conversationId || await repeatable(q,card.id))) {
      await q`update app.card set status = 'queued', attempts = greatest(attempts - 1, 0), last_error = 'kill_switch', lease_owner = null, lease_expires_at = null, updated_at = now()
              where id = ${card.id} and status = 'running' and lease_owner = ${OWNER}`;
      await cardEvent(q, card.id, 'status', 'system', null, { to: 'queued', reason: 'kill_switch' });
      publish(TOPIC.card); return;
    }
    if (result.status === 'cancelled') {
      await q`update app.card set status = 'cancelled', lease_owner = null, lease_expires_at = null, finished_at = now(), progress = null, updated_at = now()
              where id = ${card.id} and status = 'running'`;
      await cardEvent(q, card.id, 'status', 'user', null, { to: 'cancelled' });
      publish(TOPIC.card); return;
    }
    await this.failOrRetry(card, err);
  }

  /** Failed run: retry with back-off while attempts remain, else mark the card failed. */
  private async failOrRetry(card: Row, error: string, final = false): Promise<void> {
    const q = db();
    const msg = scrub(error).slice(0, 1000);
    const [cur] = await q`select attempts, max_attempts from app.card where id = ${card.id}`;
    const canRetry = !final && cur && cur.attempts < cur.max_attempts && (!card.conversation_id || await repeatable(q,card.id));
    if (canRetry) {
      await q`update app.card set status = 'queued', not_before = now() + make_interval(secs => ${30 * Number(cur.attempts)}), last_error = ${msg},
                     lease_owner = null, lease_expires_at = null, updated_at = now() where id = ${card.id} and status = 'running'`;
      await cardEvent(q, card.id, 'retry', 'system', null, { error: msg, attempt: cur.attempts });
    } else {
      await q`update app.card set status = 'failed', last_error = ${msg}, lease_owner = null, lease_expires_at = null, finished_at = now(), progress = null, updated_at = now()
              where id = ${card.id} and status = 'running'`;
      await cardEvent(q, card.id, 'error', 'system', null, { error: msg });
      // Chat shows the current card status. A transcript error would survive a successful retry.
    }
    publish(TOPIC.card);
  }

  // ---- cancel ---------------------------------------------------------------------------------------------------------

  /** SIGTERM the run of a card (if it runs here). The card ends up `cancelled`. */
  async cancelCard(cardId: string): Promise<void> {
    const a = this.active.get(cardId);
    if (a && !a.code) {
      a.cancelReason = 'user'; a.handle?.cancel('user');
      // Signal first: Stop must never wait for the database while a reply transaction is open.
      void this.cancelDelegated(cardId).catch((e) => log('dispatcher', `cancel delegated children failed: ${(e as Error).message}`));
      return;
    }
    const q = db();
    await q`update app.card set status = 'cancelled', lease_owner = null, lease_expires_at = null, finished_at = now(), updated_at = now()
            where id = ${cardId} and status in ('queued','waiting_child','waiting_human','running')`;
    const blocked = await q`update app.change_request set status='blocked',updated_at=now()
        where card_id=${cardId} and status in ('submitted','reviewing','awaiting_approval','approved') returning id`;
    if (blocked.length) {
      await q`update app.approval set status='expired', decided_at=now(),note='Proposal cancelled or access removed.'
        where change_request_id=${blocked[0]!.id} and status='pending'`;
      publish(TOPIC.approval);
    }
    await cardEvent(q, cardId, 'status', 'user', null, { to: 'cancelled' });
    await this.cancelDelegated(cardId);
    publish(TOPIC.card);
  }

  /** Cancelling a coordinator cancels the specialists it asked with ask_specialist and may still wait for. */
  private async cancelDelegated(cardId: string): Promise<void> {
    const children = await db()`select id from app.card where parent_card_id=${cardId} and input->>'delegated'='true'
      and status in ('queued','running','waiting_child','waiting_human')`;
    for (const child of children) await this.cancelCard(child.id);
  }

  // ---- sweep ----------------------------------------------------------------------------------------------------------

  private async expireLease(cardId: string, why: string, deadOwner?: string): Promise<void> {
    // Claiming must not race with revoking the old run or a late heartbeat.
    await db().begin(async tx => {
      const [old] = await tx`select * from app.card where id=${cardId}
        and status in ('running','waiting_child') and lease_owner is not null
        and ${deadOwner ? tx`lease_owner=${deadOwner}` : tx`lease_expires_at < now()`} for update`;
      if (!old) return;
      const runs = await tx`update app.run set status='failed',error=${why},finished_at=now()
        where card_id=${cardId} and status in ('starting','running') returning id`;
      for (const run of runs) {
        await revokeRunToken(tx,run.id);
        await emitRunEvent(tx, { type:'run.failed',runId:run.id,error:why }, { runId:run.id,cardId,conversationId:old.conversation_id });
      }
      const [delivered] = old.conversation_id
        ? await tx`select id from app.message where card_id=${cardId} and role='assistant' limit 1` : [];
      const next = old.status === 'waiting_child' ? 'waiting_child' : delivered ? 'done'
        : old.attempts < old.max_attempts && (!old.conversation_id || await repeatable(tx,cardId)) ? 'queued' : 'failed';
      await tx`update app.card set status=${next},last_error=${delivered ? null : why},
        finished_at=${next === 'done' || next === 'failed' ? tx`now()` : null},
        lease_owner=null,lease_expires_at=null,updated_at=now() where id=${cardId}`;
      await cardEvent(tx,cardId,'lease_lost','system',null,{ reason:why, now:next });
    });
    publish(TOPIC.card);
  }

  async recheckAccess(): Promise<void> {
    const q = db();
    const rows = await q`select c.id from app.card c where c.status in ('queued','running','waiting_child','waiting_human')
      and (c.status <> 'queued' or c.not_before is null or c.not_before<=now())
      and not app_private.card_access_ok(c) limit 500`;
    for (const row of rows) {
      await q`update app.run_token set revoked_at=now() where card_id=${row.id} and revoked_at is null`;
      await this.cancelCard(row.id);
    }
  }

  async sweep(): Promise<void> {
    const q = db();
    await this.recheckAccess();
    // 1. Expired leases (never for a card that runs in this process: its heartbeat handles it).
    const stale = await q`select id from app.card where status in ('running','waiting_child') and lease_expires_at < now()`;
    for (const r of stale) {
      const a = this.active.get(r.id);
      if (a) { if (!a.cancelReason) { a.cancelReason = 'lease_lost'; a.handle?.cancel('lease_lost'); } continue; }
      await this.expireLease(r.id, 'lease expired');
    }
    // 2. Approvals past their expiry.
    await this.gate.expireDue();
    // 3. Reviewed changes continue through the gate.
    await this.gate.continueReviewed();
    await this.settleWaiting();
    publish(TOPIC.card);
  }

  /** Waiting cards whose descendants are all terminal become done. */
  async settleWaiting(): Promise<void> {
    const q = db();
    const waiting = await q`select c.id from app.card c where c.status = 'waiting_child' and c.kind <> 'change_proposal' and c.lease_owner is null
                            and not exists (select 1 from app.run r where r.card_id = c.id and r.status in ('starting','running'))`;
    for (const w of waiting) {
      if (this.active.has(w.id)) continue;
      if (await descendantsSettled(q, w.id)) {
        const [u] = await q`update app.card set status = 'done', finished_at = now(), updated_at = now() where id = ${w.id} and status = 'waiting_child' returning id`;
        if (u) await cardEvent(q, w.id, 'status', 'system', null, { to: 'done', reason: 'all child cards finished' });
      }
    }
  }

  /** For tests and the API: make the next tick sweep immediately. */
  forceSweepNextTick(): void { this.lastSweep = 0; }
}

function parseRoute(output: string): { status: string; card_id: string } | null {
  const tryParse = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };
  let v = tryParse(output) as Row | null;
  if (v && typeof v === 'object' && typeof v.result === 'string') v = tryParse(v.result) as Row | null;
  if (v && typeof v === 'object' && typeof v.card_id === 'string') return { status: v.status ?? 'routed', card_id: v.card_id };
  return null;
}
