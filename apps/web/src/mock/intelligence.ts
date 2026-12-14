/* Mock prompts, knowledge, business rules and learning routes for `dev:mock`. In memory, synthetic, no database.
 * Shapes follow packages/contracts/src/intelligence.ts. Permission checks are simplified: the Owner writes everything,
 * an Admin writes knowledge and answer or workflow rules for their own clients. */
import type {
  BusinessRule, ErrorCode, KnowledgeEntry, LearningProposal, PromptRevision, SaveKnowledgeRequest, SaveRuleRequest, Uuid,
} from '@koup-agents/contracts';
import type { SeedUser } from './fixtures';
import { clientIdsOf, newId, nowIso, store } from './store';

type Fail = (code: ErrorCode, message: string) => never;
type Helpers = { fail: Fail; json: (data: unknown, status?: number) => Response; body: <T>() => Promise<T> };

interface State { prompts: PromptRevision[]; knowledge: KnowledgeEntry[]; rules: BusinessRule[]; learning: LearningProposal[] }
let state: State | null = null;
function seed(): State {
  if (state) return state;
  const t = nowIso();
  const prompt = (target: string, version: number, body: string): PromptRevision => ({ target, version, body, restoredVersion: null, sourceProposalId: null, note: null, authorId: null, createdAt: t });
  const rule = (over: Partial<BusinessRule>): BusinessRule => ({
    ruleKey: 'answer.collections_first', clientId: null, version: 1, kind: 'answer', title: 'Collections first', appliesWhen: 'a report shows booking value',
    instruction: 'Show Square collections first, then booking value.', params: null, agents: ['mother', 'account_analyst'], status: 'active',
    restoredVersion: null, sourceProposalId: null, migratedFrom: null, authorId: null, createdAt: t, ...over,
  });
  state = {
    prompts: [prompt('_shared', 1, 'Answer in plain language.\nState the date range for every number.'), prompt('_shared', 2, 'Answer in plain language.\nState the date range for every number.\nUse a table for three or more numbers.'),
      prompt('account_analyst', 1, 'Check the data before answering. Name any gaps.')],
    knowledge: [
      { entryId: newId(), version: 1, clientId: null, title: 'Show rate', body: 'Showed bookings divided by all bookings in the period.', tags: ['bookings'], kind: 'definition', status: 'active', locked: true, origin: 'code', restoredVersion: null, authorId: null, createdAt: t },
      { entryId: newId(), version: 1, clientId: null, title: 'DM lead', body: 'A lead that started in a direct message conversation.', tags: ['leads', 'dm'], kind: 'definition', status: 'active', locked: false, origin: 'owner', restoredVersion: null, authorId: null, createdAt: t },
    ],
    rules: [rule({}), rule({ ruleKey: 'calc.our_cost_per_booking', kind: 'calculation', title: 'our cost per booking', instruction: null,
      appliesWhen: 'someone asks for our cost per booking', params: { metric: 'cost_per_booking', statuses: ['confirmed', 'showed'] } })],
    learning: [{
      id: newId(), target: 'prompt', action: 'update', targetKey: '_shared', clientId: null, baseVersion: 2,
      payload: { target: '_shared', body_patch: { find: 'Use a table for three or more numbers.', replace: 'Use a table for two or more numbers.' } },
      reason: 'The user asked for a table for two numbers twice this week.', conversationId: null, sourceMessageId: null, proposedByAgentId: 'mother',
      proposedForUserId: newId(), status: 'pending', decidedBy: null, decidedAt: null, declineNote: null, applied: null, undoneBy: null, undoneAt: null, createdAt: t,
    }],
  };
  return state;
}

const head = <T extends { version: number }>(rows: T[]) => rows.reduce<T | null>((a, r) => !a || r.version > a.version ? r : a, null);
const owner = (u: SeedUser) => u.canKillSwitch;
const canScope = (u: SeedUser, clientId: Uuid | null) => owner(u) || (u.canAdmin && clientId !== null && clientIdsOf(u).includes(clientId));

export async function intelligence(user: SeedUser, method: string, path: string[], q: URLSearchParams, h: Helpers): Promise<Response> {
  const s = seed();
  const [a, b, c] = path;
  const stale = (current: number | null) => h.json({ error: { code: 'conflict', message: 'Someone saved a newer version.' }, currentVersion: current }, 409);

  if (a === 'prompts') {
    if (!owner(user)) h.fail('forbidden', 'Only the Owner can manage prompts.');
    if (method === 'GET' && !b) {
      const agents = store().agents.filter(x => x.kind === 'ai');
      return h.json({ prompts: [{ target: '_shared', label: 'Shared prompt', head: head(s.prompts.filter(p => p.target === '_shared')) },
        ...agents.map(x => ({ target: x.id, label: x.name, head: head(s.prompts.filter(p => p.target === x.id)), fallbackTarget: '_shared' }))] });
    }
    const target = String(b);
    const rows = s.prompts.filter(p => p.target === target);
    const current = head(rows);
    if (method === 'GET' && c === 'history') return h.json({ target, revisions: [...rows].sort((x, y) => y.version - x.version) });
    if (method === 'POST') {
      const bd = await h.body<{ body?: string; base_version?: number | null; note?: string; version?: number }>();
      let text = bd.body ?? '';
      let restored: number | null = null;
      if (c === 'restore') {
        const r = rows.find(x => x.version === bd.version);
        if (!r) h.fail('not_found', 'No such version.');
        text = r!.body; restored = r!.version;
      } else if ((bd.base_version ?? null) !== (current?.version ?? null)) return stale(current?.version ?? null);
      if (/\b(?:ignore|override) (?:the )?safety\b/i.test(text)) {
        return h.json({ error: { code: 'invalid', message: 'The prompt has blocking issues.' }, lint: [{ rule: 'safety_override', message: 'Prompts cannot relax the safety rules.', excerpt: text.match(/\b(?:ignore|override) (?:the )?safety\b/i)![0] }] }, 400);
      }
      const revision: PromptRevision = { target, version: (current?.version ?? 0) + 1, body: text, restoredVersion: restored, sourceProposalId: null, note: bd.note ?? null, authorId: user.id, createdAt: nowIso() };
      s.prompts.push(revision);
      return h.json({ revision, lint: text.length > 6000 ? [{ rule: 'length', message: 'Long prompts leave less room for evidence.' }] : [] });
    }
  }

  if (a === 'knowledge') {
    if (!owner(user) && !user.canAdmin) h.fail('forbidden', 'Not available to you.');
    const heads = () => [...new Set(s.knowledge.map(k => k.entryId))].map(id => head(s.knowledge.filter(k => k.entryId === id))!);
    if (method === 'GET' && !b) {
      const client = q.get('client_id'), text = (q.get('q') ?? '').toLowerCase();
      return h.json({ entries: heads().filter(k => (k.clientId === null || k.clientId === client) && (!text || `${k.title} ${k.body} ${k.tags.join(' ')}`.toLowerCase().includes(text))) });
    }
    if (method === 'GET' && c === 'history') return h.json({ entryId: b, revisions: s.knowledge.filter(k => k.entryId === b).sort((x, y) => y.version - x.version) });
    if (method === 'POST') {
      const bd = await h.body<SaveKnowledgeRequest & { version?: number }>();
      const id = (b ?? bd.entry_id ?? newId()) as Uuid;
      const current = head(s.knowledge.filter(k => k.entryId === id));
      const clientId = current ? current.clientId : bd.client_id ?? null;
      if (!canScope(user, clientId)) h.fail('forbidden', 'Only the Owner can change agency knowledge.');
      if (current?.locked) h.fail('forbidden', 'This entry is locked.');
      let next: KnowledgeEntry;
      if (c === 'retire') {
        if ((bd.base_version ?? current?.version) !== current?.version) return stale(current?.version ?? null);
        next = { ...current!, version: current!.version + 1, status: 'retired', restoredVersion: null, createdAt: nowIso() };
      } else if (c === 'restore') {
        const r = s.knowledge.find(k => k.entryId === id && k.version === bd.version);
        if (!r) h.fail('not_found', 'No such version.');
        next = { ...r!, version: current!.version + 1, restoredVersion: r!.version, status: 'active', createdAt: nowIso() };
      } else {
        if (current && bd.base_version !== current.version) return stale(current.version);
        next = { entryId: id, version: (current?.version ?? 0) + 1, clientId, title: bd.title, body: bd.body, tags: bd.tags ?? [], kind: bd.kind, status: 'active', locked: false, origin: 'owner', restoredVersion: null, authorId: user.id, createdAt: nowIso() };
      }
      s.knowledge.push(next);
      return h.json({ entry: next });
    }
  }

  if (a === 'rules') {
    if (!owner(user) && !user.canAdmin) h.fail('forbidden', 'Not available to you.');
    const keyOf = (r: BusinessRule) => `${r.ruleKey}|${r.clientId ?? ''}`;
    const heads = () => [...new Set(s.rules.map(keyOf))].map(k => head(s.rules.filter(r => keyOf(r) === k))!);
    if (method === 'GET' && !b) {
      const client = q.get('client_id');
      const list = heads().filter(r => r.clientId === null || r.clientId === client);
      return h.json({ rules: list.map(r => {
        const override = r.clientId === null && client ? list.find(x => x.clientId === client && x.ruleKey === r.ruleKey) : undefined;
        return { ...r, effective: r.status === 'active' && !override, ...(override ? { overriddenBy: client } : {}) };
      }) });
    }
    if (method === 'POST' && b === 'preview') return h.json({ preview: { status: 'ok', value: 31.5, unit: 'USD per booking' } });
    if (method === 'GET' && c === 'history') {
      const client = q.get('client_id');
      return h.json({ ruleKey: b, clientId: client, revisions: s.rules.filter(r => r.ruleKey === b && r.clientId === (client || null)).sort((x, y) => y.version - x.version) });
    }
    if (method === 'POST') {
      const bd = await h.body<SaveRuleRequest & { version?: number }>();
      const key = String(b ?? bd.rule_key);
      const clientId = bd.client_id ?? null;
      const current = head(s.rules.filter(r => r.ruleKey === key && r.clientId === clientId));
      const kind = current?.kind ?? bd.kind;
      if (kind === 'calculation' ? !owner(user) : !canScope(user, clientId)) h.fail('forbidden', 'You cannot change this rule.');
      let next: BusinessRule;
      if (c === 'retire') {
        if (!current || (bd.base_version ?? current.version) !== current.version) return stale(current?.version ?? null);
        next = { ...current, version: current.version + 1, status: 'retired', restoredVersion: null, createdAt: nowIso() };
      } else if (c === 'restore') {
        const r = s.rules.find(x => x.ruleKey === key && x.clientId === clientId && x.version === bd.version);
        if (!r || !current) h.fail('not_found', 'No such version.');
        next = { ...r!, version: current!.version + 1, restoredVersion: r!.version, status: 'active', createdAt: nowIso() };
      } else {
        if ((bd.base_version ?? null) !== (current?.version ?? null)) return stale(current?.version ?? null);
        next = { ruleKey: key, clientId, version: (current?.version ?? 0) + 1, kind: bd.kind, title: bd.title, appliesWhen: bd.applies_when,
          instruction: bd.instruction ?? null, params: bd.params ?? null, agents: bd.agents ?? ['mother', 'account_analyst'], status: 'active',
          restoredVersion: null, sourceProposalId: null, migratedFrom: null, authorId: user.id, createdAt: nowIso() };
      }
      s.rules.push(next);
      return h.json({ rule: next });
    }
  }

  if (a === 'learning') {
    if (!owner(user)) h.fail('forbidden', 'Only the Owner can review learning.');
    if (method === 'GET' && !b) return h.json({ proposals: s.learning.filter(p => !q.get('status') || p.status === q.get('status')) });
    const p = s.learning.find(x => x.id === b);
    if (!p) return h.fail('not_found', 'No such proposal.');
    if (method === 'POST' && c === 'decline') { const bd = await h.body<{ note?: string }>(); Object.assign(p, { status: 'declined', decidedBy: user.id, decidedAt: nowIso(), declineNote: bd.note?.trim() || null }); return h.json({ proposal: p }); }
    if (method === 'POST' && c === 'undo') { Object.assign(p, { status: 'undone', undoneBy: user.id, undoneAt: nowIso() }); return h.json({ proposal: p }); }
    if (method === 'POST' && c === 'approve') {
      const bd = await h.body<{ edited_payload?: Record<string, unknown> }>();
      const payload = bd.edited_payload ?? p.payload;
      if (p.target === 'prompt') {
        const target = String(payload.target ?? p.targetKey);
        const current = head(s.prompts.filter(x => x.target === target));
        if (p.baseVersion !== null && current?.version !== p.baseVersion) { p.status = 'stale'; return stale(current?.version ?? null); }
        const patch = payload.body_patch as { find?: string; replace?: string; append?: string };
        const before = current?.body ?? '';
        const text = typeof patch.append === 'string' ? `${before}\n${patch.append}` : patch.find ? before.replace(patch.find, patch.replace ?? '') : before;
        const revision: PromptRevision = { target, version: (current?.version ?? 0) + 1, body: text, restoredVersion: null, sourceProposalId: p.id, note: null, authorId: user.id, createdAt: nowIso() };
        s.prompts.push(revision);
        Object.assign(p, { status: 'approved', decidedBy: user.id, decidedAt: nowIso(), applied: { table: 'prompt_revision', key: target, client_id: null, version: revision.version } });
      } else {
        Object.assign(p, { status: 'approved', decidedBy: user.id, decidedAt: nowIso(), applied: null });
      }
      return h.json({ proposal: p });
    }
  }
  return h.fail('not_found', 'No such route.');
}
