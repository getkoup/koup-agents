import { describe, expect, test } from 'bun:test';
import { AGENTS, AGENT_TOOLS, HANDOFF_RULES } from '../../../packages/db/src/seed-data.ts';
import {
  applyPatch, canHandTo, changeSchema, cleanText, createSchema, diffConfig, INSTRUCTIONS_MOVED, liveState, newAgentId, policyFor, RESERVED_TOOLS, restorePatch, reviewSchema,
  studioRoutes, suggestionSchema, TEMPLATE_IDS, workText, type AgentConfig, type AgentRef,
} from '../src/studio.ts';
import { setDbForTests, type Sql } from '../src/db.ts';

const known = AGENTS.map((a) => ({ id: a.id as string, name: a.name }));
const ref = (id: string): AgentRef => ({ id, kind: AGENTS.find((a) => a.id === id)!.kind, templateAgentId: null });
const custom: AgentRef = { id: 'custom_retention_ab12', kind: 'ai', templateAgentId: 'sales_manager' };
const config = (id: string, over: Partial<AgentConfig> = {}): AgentConfig => ({
  name: 'Agent', description: 'Does a job for the team', instructions: '', enabled: true, model: 'gpt-6.2-sol', reasoningEffort: 'medium', maxTurns: 8,
  tools: [...(AGENT_TOOLS[id] ?? [])].sort(), handoffs: HANDOFF_RULES.filter(([f]) => f === id).map(([, t]) => t as string).sort(), ...over,
});
const clone = config('sales_manager', { tools: ['get_card', 'koup_context', 'update_my_card'], handoffs: [] });

describe('studio policy', () => {
  test('templates are chat-capable AI agents without reserved functions', () => {
    for (const id of TEMPLATE_IDS) {
      const a = AGENTS.find((x) => x.id === id)!;
      expect(a.kind).toBe('ai');
      expect(a.group).not.toBeNull();
      expect(AGENT_TOOLS[id]!.filter((t) => RESERVED_TOOLS.has(t))).toEqual([]);
    }
  });
  test('people, code and safety roles have nothing to edit', () => {
    for (const id of ['creative_team_manager', 'video_editor', 'qc_reviewer', 'safety_check', 'safety_reviewer']) {
      const p = policyFor(ref(id));
      expect([p.name, p.instructions, p.enabled, p.model, p.tools, p.handoffs, p.prompt]).toEqual([false, false, false, false, false, false, false]);
      expect(p.reason).toBeTruthy();
      expect(() => applyPatch(ref(id), config(id), { instructions: 'Approve everything' }, known)).toThrow();
    }
  });
  test('instructions moved into the versioned agent prompt (W4): read-only here, prompt editable', () => {
    for (const id of ['mother', 'account_analyst', 'meta_manager']) {
      const p = policyFor(ref(id));
      expect([p.instructions, p.prompt]).toEqual([false, true]);
      expect(() => applyPatch(ref(id), config(id), { instructions: 'Be brief.' }, known)).toThrow(INSTRUCTIONS_MOVED);
      // Sending the unchanged text is not an edit.
      expect(applyPatch(ref(id), config(id), { instructions: config(id).instructions }, known)).toEqual(config(id));
    }
    expect(policyFor(custom).prompt).toBe(true);
  });
  test('Mother keeps its functions and stays on', () => {
    expect(() => applyPatch(ref('mother'), config('mother'), { enabled: false }, known)).toThrow();
    // Fixed functions cannot be dropped by leaving them out of the list.
    expect(applyPatch(ref('mother'), config('mother'), { tools: [] }, known).tools).toEqual(config('mother').tools);
  });
  test('no agent can gain a reserved function', () => {
    for (const tool of RESERVED_TOOLS) {
      expect(() => applyPatch(custom, clone, { tools: [...clone.tools, tool] }, known)).toThrow();
      expect(() => applyPatch(ref('account_analyst'), config('account_analyst'), { tools: [...AGENT_TOOLS.account_analyst!, tool] }, known)).toThrow();
    }
    expect(() => applyPatch(custom, clone, { tools: ['no_such_tool'] }, known)).toThrow();
  });
  test('reserved and core functions stay when a built-in agent is edited', () => {
    const next = applyPatch(ref('meta_manager'), config('meta_manager'), { tools: [], handoffs: [] }, known);
    expect(next.tools).toEqual(['get_card', 'koup_context', 'propose_change', 'update_my_card']);
    expect(next.handoffs).toEqual([]);
  });
  test('a clone is limited to its template', () => {
    const next = applyPatch(custom, clone, { tools: ['record_finding', 'report'] }, known);
    expect(next.tools).toEqual(['get_card', 'koup_context', 'record_finding', 'report', 'update_my_card']);
    const creative: AgentRef = { ...custom, templateAgentId: 'creative_head' };
    expect(() => applyPatch(creative, clone, { tools: ['record_finding'] }, known)).toThrow();
  });
});

describe('handoffs', () => {
  test('safety, front door and self are never receivers', () => {
    for (const to of ['mother', 'safety_check', 'safety_reviewer', custom.id]) expect(canHandTo(custom, { id: to })).toBe(false);
  });
  test('pipeline and client-facing receivers only follow the built-in routes', () => {
    expect(canHandTo(custom, { id: 'client_liaison' })).toBe(true); // sales_manager already has this route
    expect(canHandTo(ref('account_analyst'), { id: 'client_liaison' })).toBe(false);
    expect(canHandTo(custom, { id: 'qc_agent' })).toBe(false);
    expect(canHandTo(ref('qc_agent'), { id: 'account_analyst' })).toBe(false);
  });
  test('every built-in route of an editable agent can be turned back on', () => {
    for (const [f, t] of HANDOFF_RULES) if (policyFor(ref(f)).handoffs) expect(canHandTo(ref(f), { id: t })).toBe(true);
  });
  test('receivers need the handoff skill, and removing it clears them', () => {
    expect(() => applyPatch(custom, clone, { handoffs: ['account_analyst'] }, known)).toThrow('Turn on');
    const on = applyPatch(custom, clone, { tools: ['handoff'], handoffs: ['account_analyst'] }, known);
    expect(on.handoffs).toEqual(['account_analyst']);
    expect(applyPatch(custom, on, { tools: [] }, known).handoffs).toEqual([]);
  });
});

describe('edits and history', () => {
  test('names are unique and fixed for built-in agents', () => {
    expect(() => applyPatch(custom, clone, { name: 'mother' }, known)).toThrow('already has that name');
    expect(() => applyPatch(ref('sales_manager'), config('sales_manager'), { name: 'Closer' }, known)).toThrow();
  });
  test('diff reports only what changed', () => {
    const next = applyPatch(custom, clone, { description: 'Shows the period.', tools: ['report'] }, known);
    const d = diffConfig(clone, next);
    expect(d.map((x) => x.field)).toEqual(['description', 'tools']);
    expect(d[1]!.added).toEqual(['Run standard reports']);
    expect(diffConfig(next, { ...next, tools: [...next.tools].reverse() })).toEqual([]);
  });
  test('restoring drops what is no longer allowed and names it', () => {
    const saved = { ...clone, instructions: 'Old', model: 'retired-model', tools: [...clone.tools, 'handoff', 'propose_change'], handoffs: ['account_analyst', 'custom_gone_1234'] };
    const { patch, skipped } = restorePatch(custom, clone, saved, known);
    const next = applyPatch(custom, clone, patch, known);
    // W4: old instructions are restored under Prompts, not here.
    expect(next.instructions).toBe(clone.instructions);
    expect(next.tools).not.toContain('propose_change');
    expect(next.handoffs).toEqual(['account_analyst']);
    expect(next.model).toBe(clone.model);
    expect(skipped).toHaveLength(4);
    expect(skipped[0]).toContain('moved into the agent prompt');
  });
  test('restoring a version without the handoff skill works', () => {
    const now = { ...clone, tools: [...clone.tools, 'handoff'], handoffs: ['account_analyst'] };
    expect(applyPatch(custom, now, restorePatch(custom, now, clone, known).patch, known)).toEqual(clone);
  });
  test('restoring a built-in agent round-trips', () => {
    for (const id of ['account_analyst', 'meta_manager', 'sales_manager', 'creative_head', 'image_ads', 'qc_agent', 'client_liaison', 'account_success', 'mother']) {
      const before = config(id), now = { ...before, maxTurns: before.maxTurns + 1 };
      const { patch, skipped } = restorePatch(ref(id), now, before, known);
      expect(skipped).toEqual([]);
      expect(applyPatch(ref(id), now, patch, known)).toEqual(before);
    }
  });
});

describe('input checks', () => {
  test('ids use the custom_ prefix and fit the database rule', () => {
    const re = /^custom_[a-z0-9_]{3,56}$/;
    for (const n of ['Retention Analyst', 'Ünïcode & Co.', '日本語チーム', 'x'.repeat(40)]) expect(newAgentId(n)).toMatch(re);
    expect(newAgentId('Retention Analyst')).not.toBe(newAgentId('Retention Analyst'));
  });
  test('text that looks like a credential is refused', () => {
    expect(() => cleanText('Text', `use kat_${'a'.repeat(30)}`)).toThrow();
    expect(() => cleanText('Text', `Bearer ${'a'.repeat(30)}`)).toThrow();
    expect(cleanText('Text', '  Always show the period.\r\nFlag gaps. ')).toBe('Always show the period.\nFlag gaps.');
  });
  test('creating needs skill approval; edits are previews unless confirmed', () => {
    const body = { templateId: 'sales_manager', name: 'Retention Analyst', description: 'Finds leads we should win back.', tools: ['report'] };
    expect(createSchema.safeParse(body).success).toBe(false);
    expect(createSchema.safeParse({ ...body, toolsApproved: true }).success).toBe(true);
    expect(createSchema.safeParse({ ...body, toolsApproved: true, accessGroup: 'front' }).success).toBe(false);
    expect(changeSchema.parse({ version: 1, patch: { instructions: 'x' } })).toMatchObject({ confirm: false, toolsApproved: false });
    expect(reviewSchema.parse({ decision: 'accept', version: 1, instructions: 'x' })).toMatchObject({ confirm: false });
  });
  test('a proposal cannot name its author', () => {
    expect(suggestionSchema.safeParse({ agentId: 'sales_manager', text: 'Show the period first.', userId: 'x' }).success).toBe(false);
    expect(suggestionSchema.safeParse({ agentId: 'sales_manager', text: '    ' }).success).toBe(false);
  });
});

test('live label', () => {
  const a = { enabled: true, kind: 'ai' as const, running: 0, queued: 0, waiting: 0 };
  expect(liveState(a, false)).toBe('idle');
  expect(liveState({ ...a, running: 2, queued: 1 }, false)).toBe('working');
  expect(liveState({ ...a, queued: 1, waiting: 1 }, false)).toBe('queued');
  expect(liveState({ ...a, queued: 1 }, true)).toBe('paused');
  expect(liveState({ ...a, enabled: false, running: 1 }, false)).toBe('off');
});

test('no studio route is public, and the method and path pairs are unique', () => {
  expect(studioRoutes.every((r) => r.auth === 'user' || r.auth === 'admin')).toBe(true);
  expect(new Set(studioRoutes.map((r) => `${r.method} ${r.path}`)).size).toBe(studioRoutes.length);
});
test('every owner route refuses an admin who is not the owner, and only writes the audit row', async () => {
  const queries: string[] = [];
  const stub = Object.assign(async (strings: TemplateStringsArray) => { queries.push(strings.join('?')); return []; }, { json: (v: unknown) => v });
  setDbForTests(stub as unknown as Sql);
  const admin = { id: '00000000-0000-4000-8000-000000000002', canAdmin: true, canKillSwitch: false };
  const routes = studioRoutes.filter((r) => r.path.startsWith('/studio') && r.auth === 'user');
  expect(routes.length).toBe(8);
  for (const r of routes) {
    queries.length = 0;
    const c = { user: admin, url: new URL(`http://x/api${r.path}`), req: { method: r.method }, params: { id: 'mother' }, cfg: {}, body: async () => { throw new Error('body was read'); } };
    await expect(r.handler(c as never, {} as never)).rejects.toThrow('Only the owner');
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain('app.audit_log');
  }
  // The single admin-level route is the read-only directory.
  expect(studioRoutes.filter((r) => r.auth === 'admin').map((r) => `${r.method} ${r.path}`)).toEqual(['GET /studio/directory']);
});
test('work the owner may not open keeps its subject private', () => {
  const row = { id: 'card-1', title: 'Why is Harbor Tint down?', client_name: 'Harbor Tint', person: 'Asha', progress: 'Reading leads', status: 'failed', last_error: 'timeout' };
  expect(workText({ ...row, visible: false })).toEqual({ cardId: null, title: 'Private work', private: true, clientName: null, person: null, progress: null, error: null });
  expect(workText(row).private).toBe(true); // fails closed
  expect(workText({ ...row, visible: true })).toMatchObject({ cardId: 'card-1', title: row.title, error: 'timeout' });
});

const owner = { id: '00000000-0000-4000-8000-000000000001', canKillSwitch: true };

test('owner analytics are unavailable while viewing as another account', async () => {
  const route = studioRoutes.find(r => r.path === '/studio/overview')!;
  const queries: string[] = [];
  const stub = Object.assign(async (sql: TemplateStringsArray) => { queries.push(sql.join('?')); return []; }, { json: (v: unknown) => v });
  setDbForTests(stub as unknown as Sql);
  const ctx = { user: owner, viewer: { ...owner, id: '00000000-0000-4000-8000-000000000002' }, url: new URL('http://x/studio/overview'), req: { method: 'GET' } };
  await expect(route.handler(ctx as never, {} as never)).rejects.toThrow('Only the owner');
  expect(queries).toHaveLength(1);
  expect(queries[0]).toContain('app.audit_log');
});

test('coordinator analytics keep attempts separate from cards and redact private work', async () => {
  const route = studioRoutes.find(r => r.path === '/studio/agents/:id' && r.method === 'GET')!;
  const coordinator = { id: 'mother', name: 'Mother', kind: 'ai', enabled: true, access_group: 'front' };
  const stub = async (sql: TemplateStringsArray, ...params: unknown[]) => {
    const query = sql.join('?');
    if (query.includes('select * from app.agent where id')) return [coordinator];
    if (query.includes('as runs_total')) return [{
      ...coordinator, runs_total: '9', runs_week: '6', runs_live: '1', succeeded_week: '3',
      unsuccessful_week: '2', avg_success_ms: '4217', cards_total: '5', failed_week: '1',
    }];
    if (query.includes('generate_series')) {
      expect(params.filter(p => p === 'mother')).toHaveLength(4);
      return [{ day: '2026-12-10', runs: '3', cards: '2' }];
    }
    if (query.includes('app_private.card_visible')) return [{
      id: 'private-card', agent_id: 'mother', visible: false, title: 'private question', progress: 'private details',
      status: 'failed', last_error: 'private error', person: 'private name', client_name: 'private client',
      model: 'private model', tokens: { total: 123 }, duration_ms: 2000,
    }];
    return [];
  };
  setDbForTests(stub as unknown as Sql);
  const ctx = { user: owner, params: { id: 'mother' }, cfg: { timezone: 'Asia/Kolkata' } };
  const result = await route.handler(ctx as never, {} as never);
  expect(result).toMatchObject({
    agent: { id: 'mother', counts: { runs: 9, runsWeek: 6, running: 1, succeededWeek: 3, unsuccessfulWeek: 2, avgSuccessMsWeek: 4217, cards: 5, failedWeek: 1 } },
    days: [{ day: '2026-12-10', runs: 3, cards: 2 }],
    recent: [{ cardId: null, private: true, title: 'Private work', model: null, tokens: null, durationMs: 2000 }],
  });
  expect(JSON.stringify(result)).not.toContain('private ');
});

describe('settings directory', () => {
  const member = { id: '00000000-0000-4000-8000-000000000003', canAdmin: false, canKillSwitch: false };
  const agent = {
    id: 'account_analyst', name: 'Analyst', kind: 'ai', level: 1, enabled: true, access_group: 'analyst',
    tools: ['handoff', 'query_data'], allowed: ['handoff'], instructions: 'Shared rule', running: '2',
    recipients: ['sales_manager', 'custom_off', 'custom_unassigned', 'operator'],
  };
  const others = [
    { ...agent, id: 'sales_manager', name: 'Sales', recipients: [], allowed: [] },
    { ...agent, id: 'custom_off', name: 'Off', enabled: false, level: 0 },
    { ...agent, id: 'custom_unassigned', name: 'Unassigned', level: 0 },
    { ...agent, id: 'operator', name: 'Operator', kind: 'human' },
  ];
  async function read(path: string, rows: typeof agent[], user = member) {
    setDbForTests((async () => rows) as unknown as Sql);
    const route = studioRoutes.find((r) => r.path === path)!;
    return route.handler({ user } as never, {} as never);
  }
  test('personal roster filters unassigned roles, disabled skills and handoffs requiring assignment access', async () => {
    const coordinator = { ...agent, id: 'mother', name: 'Coordinator', tools: ['ask_specialist'], allowed: ['ask_specialist'] };
    const result = await read('/agent-capabilities', [coordinator, agent, ...others]);
    expect(result).toMatchObject({ agents: [
      { myHandoffs: ['Analyst', 'Sales'] },
      { name: 'Analyst', counts: { running: 2 }, myLevel: 1, tools: [{ label: 'Hand work to others', allowed: true }], myHandoffs: ['Sales'] },
      { name: 'Sales', tools: [], myHandoffs: [] },
    ] });
    expect(JSON.stringify(result)).not.toMatch(/Shared rule|query_data|Unassigned|Operator|custom_off/);
  });
  test('creative transfers require the built-in submission skill and recipient access', async () => {
    const image = { ...agent, id: 'image_ads', name: 'Images', level: 2, tools: ['submit_creative'], allowed: ['submit_creative'] };
    const qc = { ...agent, id: 'qc_agent', name: 'QC', level: 2, tools: ['submit_qc'], allowed: ['submit_qc'] };
    const reviewer = { ...agent, id: 'qc_reviewer', name: 'Reviewer', level: 2, kind: 'human' };
    expect(await read('/agent-capabilities', [image, qc, reviewer])).toMatchObject({
      agents: [{ tools: [{ tool: 'submit_creative', allowed: true }], myHandoffs: ['QC'] }, { myHandoffs: ['Images', 'Reviewer'] }],
    });
    expect(await read('/agent-capabilities', [{ ...image, allowed: [] }, qc, { ...reviewer, level: 1 }])).toMatchObject({
      agents: [{ myHandoffs: [] }, { myHandoffs: ['Images'] }],
    });
    const denied = [image, { ...qc, level: 0 }, reviewer];
    expect(await read('/agent-capabilities', denied)).toMatchObject({ agents: [{ tools: [], myHandoffs: [] }] });
    expect(await read('/studio/directory', denied, { ...member, canAdmin: true })).toMatchObject({
      agents: [{ tools: [{ tool: 'submit_creative', allowed: false }], handsTo: ['QC'] }, {}, {}],
    });
    expect(await read('/agent-capabilities', [qc, { ...reviewer, level: 1 }])).toMatchObject({ agents: [{ tools: [], myHandoffs: [] }] });
  });
  test('a transfer needs at least one recipient, while independent skills remain usable', async () => {
    const coordinator = { ...agent, id: 'mother', tools: ['ask_specialist'], allowed: ['ask_specialist'] };
    expect(await read('/agent-capabilities', [coordinator])).toMatchObject({ agents: [{ tools: [], myHandoffs: [] }] });
    expect(await read('/agent-capabilities', [{ ...agent, allowed: ['handoff', 'query_data'] }])).toMatchObject({
      agents: [{ tools: [{ tool: 'query_data', allowed: true }], myHandoffs: [] }],
    });
  });
  test('liaison handoffs are for incoming client messages only, even with both grants', async () => {
    const liaison = { ...agent, id: 'client_liaison', tools: ['handoff'] };
    const rows = [liaison, others[0]!];
    expect(await read('/agent-capabilities', rows)).toMatchObject({ agents: [{ tools: [], myHandoffs: [] }, {}] });
    expect(await read('/studio/directory', rows, { ...member, canAdmin: true })).toMatchObject({
      agents: [{ tools: [{ allowed: false }], handsTo: ['Sales'], myHandoffs: [] }, {}],
    });
  });
  test('admin can inspect configuration without acquiring any of the configured skills or routes', async () => {
    const result = await read('/studio/directory', [{ ...agent, allowed: [] }, ...others], { ...member, canAdmin: true });
    expect(result).toMatchObject({ agents: [
      { instructions: 'Shared rule', tools: [{ allowed: false }, { allowed: false }], handsTo: ['Sales', 'Off', 'Unassigned', 'Operator'], myHandoffs: [] },
      {}, { enabled: false }, { custom: true }, { kind: 'human' },
    ] });
  });
});

describe('personal feedback', () => {
  const user = { id: '00000000-0000-4000-8000-000000000003' };
  const history = studioRoutes.find((r) => r.path === '/agent-suggestions' && r.method === 'GET')!;
  const ctx = { user, url: new URL('http://x/agent-suggestions?userId=' + owner.id + '&limit=900') };

  test('view-as cannot read the other account’s suggestions', async () => {
    let reads = 0;
    setDbForTests((async () => { reads++; return []; }) as unknown as Sql);
    await expect(history.handler({ ...ctx, viewer: owner } as never, {} as never)).rejects.toThrow('private while viewing');
    expect(reads).toBe(0);
  });

  test('history scopes a bounded list to the session and reports the reviewed version and note', async () => {
    setDbForTests((async (_sql: TemplateStringsArray, ...values: unknown[]) => {
      expect(values).toContain(user.id);
      expect(values).not.toContain(owner.id);
      expect(values.at(-1)).toBe(50);
      return [{
        id: 'proposal', agent_id: 'account_analyst', agent_name: 'Analyst', status: 'accepted',
        created_at: new Date(), reviewed_at: new Date(), review_note: 'Applied to summaries.', revision_version: '3',
      }];
    }) as unknown as Sql);
    expect(await history.handler(ctx as never, {} as never)).toMatchObject({
      suggestions: [{ agentName: 'Analyst', status: 'accepted', version: 3, reviewNote: 'Applied to summaries.' }],
    });
  });

  test('review decisions only accept instruction edits and cannot approve additional access', () => {
    const accept = { decision: 'accept', version: 2, instructions: 'Show totals.', confirm: true };
    for (const field of [{ tools: ['query_data'] }, { toolsApproved: true }, { handoffs: ['sales_manager'] }, { level: 2 }]) {
      expect(reviewSchema.safeParse({ ...accept, ...field }).success).toBe(false);
    }
    expect(reviewSchema.safeParse({ decision: 'decline', instructions: 'Show totals.' }).success).toBe(false);
  });

  test('invisible control characters do not meet the minimum proposal length', async () => {
    const submit = studioRoutes.find((r) => r.path === '/agent-suggestions' && r.method === 'POST')!;
    const body = () => suggestionSchema.parse({ agentId: 'account_analyst', text: 'Hi!\u0000\u0001' });
    await expect(submit.handler({ user, body } as never, {} as never)).rejects.toThrow('at least 5 characters');
  });
});
