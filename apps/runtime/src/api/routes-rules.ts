// Business rules API (build plan 3.6; W5). Reads: the Owner and Admins, for the
// agency and their own clients. Writes (decision D4): the Owner for every
// agency rule and every calculation; the Owner or an Admin with access to that
// client for a client's answer and workflow rules. View as sessions are
// refused by the router for these paths.
import { z } from 'zod';
import { RULE_KINDS, type RuleHistoryResponse, type RulesListResponse, type SaveRuleResponse } from '@koup-agents/contracts';
import { audit } from '../audit.ts';
import { db } from '../db.ts';
import { businessRule, listRules, previewRule, RULE_KEY_RE, ruleHead, ruleHistory, writeRuleRevision } from '../rules.ts';
import { bad, isUuid, notFound } from '../util.ts';
import { json } from './http.ts';
import { readableClients, requireScopeWriter, staleResponse } from './routes-knowledge.ts';
import type { Route } from './router.ts';

const NO_STORE = { 'cache-control': 'private, no-store' };
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'Expected a UUID.');
const version = z.number().int().min(1).max(1_000_000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

const saveBody = z.object({
  rule_key: z.string().regex(RULE_KEY_RE, 'Use a lower-case rule key.'), client_id: uuid.nullable().optional(),
  base_version: version.optional(), kind: z.enum(RULE_KINDS), title: z.string().max(200), applies_when: z.string().max(600),
  instruction: z.string().max(2000).optional(), params: z.record(z.string(), z.unknown()).optional(),
  agents: z.array(z.string().max(64)).max(16).optional(),
}).strict();
const retireBody = z.object({ client_id: uuid.nullable().optional(), base_version: version.optional() }).strict();
const inheritBody = z.object({ client_id: uuid, base_version: version.optional() }).strict();
const restoreBody = z.object({ client_id: uuid.nullable().optional(), version }).strict();
// rule_key is an optional extension: with it, `before` shows the definition in force today.
const previewBody = z.object({
  client_id: uuid, params: z.record(z.string(), z.unknown()), from: day, to: day,
  rule_key: z.string().regex(RULE_KEY_RE).optional(),
}).strict();

function ruleKey(raw: string | undefined): string {
  if (!raw || !RULE_KEY_RE.test(raw)) throw notFound('No such rule.');
  return raw;
}

async function readableScope(c: { user: Parameters<typeof readableClients>[1] }, clientId: string | null): Promise<void> {
  const clients = await readableClients(db(), c.user);
  if (clientId !== null && (!isUuid(clientId) || !clients.includes(clientId))) throw notFound('This client is unavailable.');
}

export const ruleRoutes: Route[] = [
  { method: 'GET', path: '/rules', auth: 'user', async handler(c) {
    const clientId = c.url.searchParams.get('client_id') || null;
    await readableScope(c, clientId);
    return json({ rules: await listRules(db(), clientId) } satisfies RulesListResponse, 200, NO_STORE);
  }},
  { method: 'GET', path: '/rules/:key/history', auth: 'user', async handler(c) {
    const key = ruleKey(c.params.key);
    const clientId = c.url.searchParams.get('client_id') || null;
    await readableScope(c, clientId);
    return json({ ruleKey: key, clientId, revisions: await ruleHistory(db(), key, clientId) } satisfies RuleHistoryResponse, 200, NO_STORE);
  }},
  { method: 'POST', path: '/rules/preview', auth: 'user', async handler(c) {
    const b = await c.body(previewBody);
    if (b.from > b.to) throw bad('from must not be after to.');
    // Calculations are Owner-only in every scope.
    const preview = await db().begin(async tx => {
      await requireScopeWriter(tx, c.user, b.client_id, true);
      return previewRule(tx, { clientId: b.client_id, params: b.params, from: b.from, to: b.to, ruleKey: b.rule_key });
    });
    return json({ preview }, 200, NO_STORE);
  }},
  { method: 'POST', path: '/rules', auth: 'user', async handler(c) {
    const b = await c.body(saveBody);
    const clientId = b.client_id ?? null;
    try {
      const rule = await db().begin(async tx => {
        await requireScopeWriter(tx, c.user, clientId, b.kind === 'calculation');
        const saved = await writeRuleRevision(tx, {
          ruleKey: b.rule_key, clientId, baseVersion: b.base_version ?? null, kind: b.kind, title: b.title,
          appliesWhen: b.applies_when, instruction: b.instruction ?? null, params: b.params ?? null, agents: b.agents, authorId: c.user.id,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'rule_save', targetType: 'business_rule',
          targetId: saved.ruleKey, clientId, outcome: 'allowed', details: { version: saved.version, kind: saved.kind } });
        return saved;
      });
      return json({ rule } satisfies SaveRuleResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
  { method: 'POST', path: '/rules/:key/retire', auth: 'user', async handler(c) {
    const key = ruleKey(c.params.key);
    const b = await c.body(retireBody);
    const clientId = b.client_id ?? null;
    try {
      const rule = await db().begin(async tx => {
        await requireScopeWriter(tx, c.user, clientId);
        const head = await ruleHead(tx, key, clientId);
        // A client may switch off an agency rule it has no row for: the
        // retired client row is an override to "off" for that client only.
        const source = head ?? (clientId ? await ruleHead(tx, key, null) : undefined);
        if (!source) throw notFound('No such rule.');
        if (source.kind === 'calculation') await requireScopeWriter(tx, c.user, clientId, true);
        if (head?.status === 'retired') throw bad('This rule is already retired.');
        const from = businessRule(source);
        const saved = await writeRuleRevision(tx, {
          ruleKey: key, clientId, baseVersion: head ? (b.base_version ?? Number(head.version)) : (b.base_version ?? null),
          kind: from.kind, title: from.title, appliesWhen: from.appliesWhen, instruction: from.instruction, params: from.params,
          agents: from.agents, status: 'retired', authorId: c.user.id,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'rule_retire', targetType: 'business_rule',
          targetId: key, clientId, outcome: 'allowed', details: { version: saved.version } });
        return saved;
      });
      return json({ rule } satisfies SaveRuleResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
  // "Use the agency default again": an 'inherited' client revision drops the
  // override (active or switched off) so the agency row applies again. The
  // client history is kept, so the override can be restored later.
  { method: 'POST', path: '/rules/:key/inherit', auth: 'user', async handler(c) {
    const key = ruleKey(c.params.key);
    const b = await c.body(inheritBody);
    try {
      const rule = await db().begin(async tx => {
        await requireScopeWriter(tx, c.user, b.client_id);
        const head = await ruleHead(tx, key, b.client_id);
        if (!head) throw notFound('No such rule.');
        if (head.kind === 'calculation') await requireScopeWriter(tx, c.user, b.client_id, true);
        if (head.status === 'inherited') throw bad('This client already uses the agency rule.');
        if (!await ruleHead(tx, key, null)) throw bad('There is no agency rule to fall back to. Turn it off here instead.');
        const from = businessRule(head);
        const saved = await writeRuleRevision(tx, {
          ruleKey: key, clientId: b.client_id, baseVersion: b.base_version ?? Number(head.version), kind: from.kind, title: from.title,
          appliesWhen: from.appliesWhen, instruction: from.instruction, params: from.params, agents: from.agents,
          status: 'inherited', authorId: c.user.id,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'rule_inherit', targetType: 'business_rule',
          targetId: key, clientId: b.client_id, outcome: 'allowed', details: { version: saved.version } });
        return saved;
      });
      return json({ rule } satisfies SaveRuleResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
  { method: 'POST', path: '/rules/:key/restore', auth: 'user', async handler(c) {
    const key = ruleKey(c.params.key);
    const b = await c.body(restoreBody);
    const clientId = b.client_id ?? null;
    try {
      const rule = await db().begin(async tx => {
        await requireScopeWriter(tx, c.user, clientId);
        const head = await ruleHead(tx, key, clientId);
        if (!head) throw notFound('No such rule.');
        if (head.kind === 'calculation') await requireScopeWriter(tx, c.user, clientId, true);
        const [old] = await tx`select * from app.business_rule_revision where rule_key=${key}
          and client_id is not distinct from ${clientId}::uuid and version=${b.version}`;
        if (!old) throw notFound('No such version.');
        if (Number(old.version) === Number(head.version)) throw bad('That version is already current.');
        const from = businessRule(old);
        const saved = await writeRuleRevision(tx, {
          ruleKey: key, clientId, baseVersion: Number(head.version), kind: from.kind, title: from.title,
          appliesWhen: from.appliesWhen, instruction: from.instruction, params: from.params, agents: from.agents,
          status: from.status, authorId: c.user.id, restoredVersion: from.version,
        });
        await audit(tx, { actorKind: 'user', actorUserId: c.user.id, action: 'rule_restore', targetType: 'business_rule',
          targetId: key, clientId, outcome: 'allowed', details: { version: saved.version, restored: from.version } });
        return saved;
      });
      return json({ rule } satisfies SaveRuleResponse, 200, NO_STORE);
    } catch (e) { return staleResponse(e); }
  }},
];
