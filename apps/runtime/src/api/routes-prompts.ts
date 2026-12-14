// Prompts API (build plan 3.6). Owner: W4.
//
// GET  /prompts                    every editable prompt and its head
// GET  /prompts/:target/history    its versions, newest first
// POST /prompts/:target            save { body, base_version, note? }; 409 when stale
// POST /prompts/:target/restore    { version }: writes a new version equal to that one
// POST /prompts/:target/test       { body, question, client_id?, agent_id? }: runs the unsaved draft once (202)
// GET  /prompts/tests/:id          that test's state and answer
//
// Owner only, never from a View as session (the router already refuses those;
// this rechecks and audits the denial like Studio does). A save takes effect on
// the next run: the dispatcher reads app.prompt_head per run.
import { SHARED_PROMPT_TARGET, type PromptHistoryResponse, type PromptTestResult, type TestPromptStarted, type PromptLintRejection, type PromptsListResponse, type SavePromptResponse, type StaleConflict } from '@koup-agents/contracts';
import { z } from 'zod';
import { audit } from '../audit.ts';
import { db, type Q } from '../db.ts';
import { lintPrompt } from '../prompt/lint.ts';
import { promptTestResult, startPromptTest } from '../prompt/test-run.ts';
import { isPromptTarget, PromptConflict, promptHead, promptHistory, promptVersion, writePromptRevision } from '../prompt/revisions.ts';
import { bad, forbidden, isUuid, notFound, type Row } from '../util.ts';
import { json, type Ctx } from './http.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };

const saveBody = z.object({
  body: z.string().max(50_000),
  base_version: z.number().int().positive().nullable(),
  note: z.string().trim().max(500).optional(),
}).strict();
const restoreBody = z.object({ version: z.number().int().positive() }).strict();
const testBody = z.object({
  body: z.string().max(50_000),
  question: z.string().trim().min(1).max(4000),
  client_id: z.string().uuid().nullable().optional(),
  agent_id: z.string().max(64).optional(),
}).strict();

async function requireOwner(c: Ctx): Promise<void> {
  if (c.user.canKillSwitch && !c.viewer) return;
  await audit(db(), { actorKind: 'user', actorUserId: (c.viewer ?? c.user).id, action: 'access_denied', targetType: 'prompt',
    targetId: c.url.pathname.slice(0, 120), outcome: 'denied', details: { reason: 'owner only', method: c.req.method } });
  throw forbidden('Only the owner can edit prompts.');
}

/** '_shared' or an AI agent that exists. Anything else is 404, so ids are not probed. */
async function target(q: Q, raw: string): Promise<{ id: string; label: string; fallbackTarget?: string }> {
  if (raw === SHARED_PROMPT_TARGET) return { id: raw, label: 'Shared (all agents)' };
  if (!isPromptTarget(raw)) throw notFound('No such prompt.');
  const [a] = await q`select id, name, template_agent_id from app.agent where id = ${raw} and kind = 'ai'`;
  if (!a) throw notFound('No such prompt.');
  return { id: a.id as string, label: a.name as string, ...(a.template_agent_id ? { fallbackTarget: a.template_agent_id as string } : {}) };
}

/** A stale base version is a 409 with the current head, so the editor can show a diff. */
async function save(c: Ctx, id: string, write: (tx: Q) => ReturnType<typeof writePromptRevision>, action: string, details: Record<string, unknown>): Promise<Response> {
  try {
    const revision = await db().begin(async tx => {
      const r = await write(tx);
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action, targetType: 'prompt', targetId: id, outcome: 'allowed',
        details: { ...details, version: r.version, chars: r.body.length } });
      return r;
    });
    const out: SavePromptResponse = { revision, lint: lintPrompt(revision.body) };
    return json(out, 200, NO_STORE);
  } catch (e) {
    if (!(e instanceof PromptConflict)) throw e;
    const head = await promptHead(db(), id);
    const out: StaleConflict & { head: typeof head } = {
      error: { code: 'conflict', message: e.message }, currentVersion: e.currentVersion, head,
    };
    return json(out, 409, NO_STORE);
  }
}

/** Blocking lint issues come back with the 400, so the editor can show each one. */
function lintOrThrow(body: string, verb = 'saved'): Response | null {
  const lint = lintPrompt(body);
  if (!lint.length) return null;
  const out: PromptLintRejection = { error: { code: 'invalid', message: `This prompt cannot be ${verb}: ${lint.map(i => i.message).join(' ')}` }, lint };
  return json(out, 400, NO_STORE);
}

const owner = (method: string, path: string, handler: (c: Ctx) => Promise<unknown>): Route =>
  ({ method, path, auth: 'user', async handler(c) { await requireOwner(c); return handler(c); } });

export const promptRoutes: Route[] = [
  owner('GET', '/prompts', async () => {
    const q = db();
    const agents = await q`select id, name, template_agent_id from app.agent where kind = 'ai' order by sort, name`;
    const heads = new Map((await q`select target from app.prompt_head`).map((r: Row) => [r.target as string, true]));
    const list: PromptsListResponse['prompts'] = [{ target: SHARED_PROMPT_TARGET, label: 'Shared (all agents)', head: await promptHead(q, SHARED_PROMPT_TARGET) }];
    for (const a of agents) {
      if (!isPromptTarget(a.id as string)) continue;
      list.push({
        target: a.id as string, label: a.name as string,
        head: heads.has(a.id as string) ? await promptHead(q, a.id as string) : null,
        ...(a.template_agent_id ? { fallbackTarget: a.template_agent_id as string } : {}),
      });
    }
    return json({ prompts: list } satisfies PromptsListResponse, 200, NO_STORE);
  }),
  owner('GET', '/prompts/:target/history', async c => {
    const t = await target(db(), c.params.target!);
    const out: PromptHistoryResponse = { target: t.id, revisions: await promptHistory(db(), t.id, 100) };
    return json(out, 200, NO_STORE);
  }),
  owner('POST', '/prompts/:target/restore', async c => {
    const { version } = await c.body(restoreBody);
    const t = await target(db(), c.params.target!);
    const old = await promptVersion(db(), t.id, version);
    if (!old) throw notFound('No such version.');
    const blocked = lintOrThrow(old.body);
    if (blocked) return blocked;
    const head = await promptHead(db(), t.id);
    return save(c, t.id, tx => writePromptRevision(tx, {
      target: t.id, body: old.body, baseVersion: head?.version ?? null, authorId: c.user.id,
      note: null, restoredVersion: version, // The history shows "Restored vN" from restoredVersion.
    }), 'prompt_restore', { restoredVersion: version });
  }),
  owner('POST', '/prompts/:target', async c => {
    const req = await c.body(saveBody);
    const t = await target(db(), c.params.target!);
    const blocked = lintOrThrow(req.body);
    if (blocked) return blocked;
    return save(c, t.id, tx => writePromptRevision(tx, {
      target: t.id, body: req.body, baseVersion: req.base_version, authorId: c.user.id, note: req.note ?? null,
    }), 'prompt_save', { baseVersion: req.base_version });
  }),
  // Test this prompt: one ordinary run of the draft under the Owner's own grants. Nothing is saved as a version,
  // and the run never reaches a conversation, a board or another turn (see prompt/test-run.ts).
  owner('POST', '/prompts/:target/test', async c => {
    const req = await c.body(testBody);
    const q = db();
    const t = await target(q, c.params.target!);
    const blocked = lintOrThrow(req.body, 'tested');
    if (blocked) return blocked;
    const agentId = t.id === SHARED_PROMPT_TARGET ? req.agent_id ?? 'mother' : t.id;
    if (t.id !== SHARED_PROMPT_TARGET && req.agent_id && req.agent_id !== t.id) throw bad('An agent prompt is tested on that agent.');
    const [agent] = await q`select id from app.agent where id=${agentId} and kind='ai' and app_private.agent_level(${c.user.id}, id) > 0`;
    if (!agent) throw notFound('No such agent.');
    const clientId = req.client_id ?? null;
    if (clientId) {
      const [ok] = await q`select 1 from app.user_client_access a join app.client_roster r on r.client_id=a.client_id
        where a.user_id=${c.user.id} and a.client_id=${clientId}`;
      if (!ok) throw notFound('No such client.');
    }
    const testId = await q.begin(async tx => {
      const id = await startPromptTest(tx, { ownerId: c.user.id, target: t.id, agentId, body: req.body, question: req.question, clientId });
      await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'prompt_test', targetType: 'prompt', targetId: t.id, outcome: 'allowed',
        details: { cardId: id, agentId, chars: req.body.length, client: !!clientId } });
      return id;
    });
    return json({ testId, agentId } satisfies TestPromptStarted, 202, NO_STORE);
  }),
  owner('GET', '/prompts/tests/:id', async c => {
    if (!isUuid(c.params.id!)) throw notFound('No such test.');
    const out: PromptTestResult | null = await promptTestResult(db(), c.user.id, c.params.id!);
    if (!out) throw notFound('No such test.');
    return json(out, 200, NO_STORE);
  }),
];
