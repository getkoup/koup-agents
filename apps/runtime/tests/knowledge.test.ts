// Knowledge store (W5): seed, search ranking, client scoping, locked entries,
// retire and restore, stale writes and D4 access, through the real router.
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { KnowledgeEntry, KnowledgeListResponse } from '@koup-agents/contracts';
import { pinnedKnowledgeForPrompt, writeKnowledgeRevision } from '../src/knowledge.ts';
import { lintKnowledge, lintRule } from '../src/prompt/lint.ts';
import { rulesHarness } from './rules-harness.ts';

const h = rulesHarness();
const { sql, call, owner, admin, member, legacyOwner, holder, outsider, client, second, hidden } = h;
const ROOT = resolve(import.meta.dir, '../../..');

const entry = (over: Record<string, unknown> = {}) => ({ title: 'Qualified lead', body: 'A lead that answered the budget question.',
  kind: 'definition', tags: ['leads'], ...over });
const save = (actor: string, body: Record<string, unknown>, status = 200) =>
  call<{ entry: KnowledgeEntry } & Record<string, unknown>>(actor, '/knowledge', status, 'POST', body);
const titles = async (actor: string, query: string) =>
  (await call<KnowledgeListResponse>(actor, query)).entries.map(e => e.title);

test('the seed is agency-wide, locked entries name the commit and source file they were copied from, and pinned titles reach the prompt', async () => {
  const seeded = await sql`select title, kind, locked, origin, client_id, tags from app.knowledge_head order by title`;
  expect(seeded).toHaveLength(24); // 0022 (16) + 0026 source-data facts (8)
  for (const s of seeded) {
    expect(s.client_id).toBeNull();
    if (!s.locked) continue;
    // origin: code:<commit>/<path>:<lines>[;<path>:<lines>]. The text was copied at that commit;
    // some sources (prompt.ts, the soul files) no longer exist, so the file is checked in that commit.
    const [, sha, rest] = /^code:([0-9a-f]{7,40})\/(.+)$/.exec(String(s.origin)) ?? [];
    expect(sha, `${s.title}: ${s.origin}`).toBeDefined();
    const files = rest!.split(';').map(part => part.replace(/:[0-9,-]+$/, ''));
    const git = (...args: string[]) => Bun.spawnSync(['git', ...args], { cwd: ROOT }).exitCode === 0;
    const history = git('rev-parse', '--verify', '--quiet', `${sha}^{commit}`);
    for (const file of files) {
      if (history) expect(git('cat-file', '-e', `${sha}:${file}`), `${s.title}: ${file}`).toBe(true);
      else expect(existsSync(resolve(ROOT, file)) || /^(apps|packages|hermes)\//.test(file), `${s.title}: ${file}`).toBe(true);
    }
  }
  expect(seeded.filter(s => !s.locked).map(s => s.title).sort()).toEqual(['Daily review thresholds', 'Glossary: CPL, CPB, ROAS, show rate']);
  expect((await pinnedKnowledgeForPrompt(sql as never, null)).map(p => p.title)).toEqual([
    'Ad, ad set and campaign status', 'Booking counts: clocks, cancellations and goals', 'DM-labelled bookings',
    'Expected booking value vs collections', 'Location and out-of-area leads', 'Money is in whole US dollars',
    'Pricing status: unavailable, unpriced, partial, complete']);
  expect(await pinnedKnowledgeForPrompt(sql as never, null, 1)).toHaveLength(1);
});

test('0026 restores the source-data facts the old prompts carried, word for word', async () => {
  const facts = await sql`select title, body, origin from app.knowledge_head where locked and origin like 'code:f6c7e12/%'
    and entry_id in (select md5('koup-knowledge:D' || n)::uuid from generate_series(1, 8) n) order by title`;
  expect(facts).toHaveLength(8);
  const git = (spec: string) => Bun.spawnSync(['git', 'show', spec], { cwd: ROOT });
  const norm = (t: string) => t.replace(/\\'/g, "'").replace(/\s+/g, ' ');
  for (const f of facts) {
    const [, sha, rest] = /^code:([0-9a-f]{7,40})\/(.+)$/.exec(String(f.origin))!;
    const shown = rest!.split(';').map(part => git(`${sha}:${part.replace(/:[0-9,-]+$/, '')}`));
    if (shown.some(r => r.exitCode !== 0)) continue; // shallow clone: the origin test above covers the shape
    const source = norm(shown.map(r => r.stdout.toString()).join('\n'));
    for (const sentence of String(f.body).split(/(?<=[.!?])\s+|\n/).filter(Boolean)) {
      expect(source.includes(norm(sentence)), `${f.title}: ${sentence}`).toBe(true);
    }
  }
  const body = (t: string) => String(facts.find(f => f.title === t)!.body);
  expect(body('Money is in whole US dollars')).toContain('Never divide by 100.');
  expect(body('Ad, ad set and campaign status')).toContain('Ad-set status exists for about half the ad sets.');
  expect(body('Booking counts: clocks, cancellations and goals')).toContain('A daily goal may be a default.');
  expect(body('Booking counts: clocks, cancellations and goals')).toContain('count non-cancelled appointments by UTC creation day');
  expect(body('Location and out-of-area leads')).toContain('`area_answer`');
  expect(body('Speed to lead: quote the human figures')).toContain('as well as the overall figure');
});

test('search ranks title matches first and hides other clients’ entries', async () => {
  await save(owner, entry({ client_id: client, title: 'Mango booking value', body: 'Mango quotes include tax.', tags: ['money', 'pinned'] }));
  await save(owner, entry({ client_id: second, title: 'Second booking value', body: 'Second quotes exclude tax.' }));
  const ranked = await titles(owner, `/knowledge?q=${encodeURIComponent('collections')}`);
  expect(ranked[0]).toBe('Expected booking value vs collections');
  // Client filter: agency entries plus that client only.
  const mango = await titles(owner, `/knowledge?client_id=${client}&q=${encodeURIComponent('booking value')}`);
  expect(mango).toContain('Mango booking value');
  expect(mango).not.toContain('Second booking value');
  // The Admin only has the first client: the second client's entry never appears.
  const adminView = await titles(admin, `/knowledge?q=${encodeURIComponent('booking value')}`);
  expect(adminView).toContain('Mango booking value');
  expect(adminView).not.toContain('Second booking value');
  await call(admin, `/knowledge?client_id=${second}`, 404);
  await call(owner, `/knowledge?client_id=${hidden}`, 404);
  // Pinned client entries reach that client's prompt only.
  expect((await pinnedKnowledgeForPrompt(sql as never, client)).map(p => p.title)).toContain('Mango booking value');
  expect((await pinnedKnowledgeForPrompt(sql as never, second)).map(p => p.title)).not.toContain('Mango booking value');
});

test('locked entries are never editable through the API or the writer', async () => {
  const [locked] = await sql`select entry_id, version, title, body, kind, tags from app.knowledge_head where locked limit 1`;
  const body = entry({ entry_id: locked!.entry_id, base_version: locked!.version, title: 'Changed' });
  expect(await save(owner, body, 403)).toMatchObject({ error: { code: 'forbidden' } });
  await call(owner, `/knowledge/${locked!.entry_id}/retire`, 403, 'POST', {});
  await call(owner, `/knowledge/${locked!.entry_id}/restore`, 403, 'POST', { version: 1 });
  await expect(sql.begin(tx => writeKnowledgeRevision(tx as never, { entryId: locked!.entry_id, baseVersion: Number(locked!.version),
    clientId: null, title: 'x title', body: 'x', kind: 'fact', tags: [], origin: 'learning:00000000-0000-0000-0000-000000000000',
    authorId: owner }))).rejects.toThrow(/locked/);
  const [after] = await sql`select version, title from app.knowledge_head where entry_id=${locked!.entry_id}`;
  expect(after).toEqual({ version: locked!.version, title: locked!.title });
});

test('update, stale base_version (409), retire, restore and history', async () => {
  const created = (await save(owner, entry({ title: 'Show rate', body: 'Showed ÷ due.', tags: ['Glossary', 'glossary'] }))).entry;
  expect(created).toMatchObject({ version: 1, clientId: null, tags: ['glossary'], status: 'active', locked: false, origin: 'owner' });
  const id = created.entryId;
  const updated = (await save(owner, entry({ entry_id: id, base_version: 1, title: 'Show rate', body: 'Showed ÷ booked and due.' }))).entry;
  expect(updated.version).toBe(2);
  expect(await save(owner, entry({ entry_id: id, base_version: 1, title: 'Show rate' }), 409))
    .toEqual({ error: { code: 'conflict', message: 'This entry changed since you opened it.' }, currentVersion: 2 } as never);
  await save(owner, entry({ entry_id: id, title: 'Show rate' }), 400);
  await save(owner, entry({ entry_id: id, base_version: 2, client_id: client, title: 'Show rate' }), 400);
  const retired = (await call<{ entry: KnowledgeEntry }>(owner, `/knowledge/${id}/retire`, 200, 'POST', { base_version: 2 })).entry;
  expect(retired).toMatchObject({ version: 3, status: 'retired' });
  expect(await titles(owner, '/knowledge?q=show%20rate')).toContain('Show rate');
  await call(owner, `/knowledge/${id}/retire`, 400, 'POST', {});
  const restored = (await call<{ entry: KnowledgeEntry }>(owner, `/knowledge/${id}/restore`, 200, 'POST', { version: 2 })).entry;
  expect(restored).toMatchObject({ version: 4, status: 'active', restoredVersion: 2, body: 'Showed ÷ booked and due.' });
  const history = await call(owner, `/knowledge/${id}/history`);
  expect(history.revisions.map((r: KnowledgeEntry) => [r.version, r.status])).toEqual([[4, 'active'], [3, 'retired'], [2, 'active'], [1, 'active']]);
  await save(owner, entry({ title: 'No', body: '' }), 400);
  await save(owner, entry({ tags: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'] }), 400);
  await save(owner, entry({ extra: 1 }), 400);
});

test('D4: Owner for agency entries; Owner or an Admin with that client for client entries; members and View as never', async () => {
  for (const actor of [admin, member, legacyOwner, holder, outsider]) await save(actor, entry({ title: 'Agency try' }), 403);
  const byAdmin = (await save(admin, entry({ client_id: client, title: 'Admin client note' }))).entry;
  expect(byAdmin).toMatchObject({ clientId: client, authorId: admin });
  await save(admin, entry({ client_id: second, title: 'Admin other client' }), 404);
  await save(outsider, entry({ client_id: client, title: 'Outsider note' }), 404);
  await save(owner, entry({ client_id: hidden, title: 'Hidden note' }), 404);
  for (const actor of [member, legacyOwner, holder]) {
    await save(actor, entry({ client_id: client, title: 'Member note' }), 403);
    await call(actor, '/knowledge', 403);
    await call(actor, `/knowledge/${byAdmin.entryId}/history`, 403);
  }
  // An Admin edits the client entry, but never an agency one.
  await save(admin, entry({ entry_id: byAdmin.entryId, base_version: 1, title: 'Admin client note' }));
  const [agency] = await sql`select entry_id, version from app.knowledge_head where client_id is null and not locked limit 1`;
  await save(admin, entry({ entry_id: agency!.entry_id, base_version: agency!.version }), 403);
  await call(admin, `/knowledge/${agency!.entry_id}/retire`, 403, 'POST', {});
  // A client's entry is invisible to an Admin without that client.
  const secondEntry = (await save(owner, entry({ client_id: second, title: 'Second only' }))).entry;
  await call(admin, `/knowledge/${secondEntry.entryId}/history`, 404);
  await call(admin, `/knowledge/${secondEntry.entryId}/retire`, 404, 'POST', {});
  const viewAs = await h.viewAs();
  for (const [path, method, body] of [['/knowledge', 'GET', undefined], ['/knowledge', 'POST', entry({ client_id: client })],
    [`/knowledge/${byAdmin.entryId}/retire`, 'POST', {}]] as const) {
    expect((await h.handle(viewAs, path, method, body)).status).toBe(403);
    expect((await h.handle(null, path, method, body)).status).toBe(401);
  }
});

test('no seeded prompt, knowledge entry or rule tells the model to drop cancelled bookings by default', async () => {
  // answer.bookings_count_all_created (0026): answers count every booking created in the period, including ones
  // cancelled later, and leave cancelled bookings out only when the user asks. A follow-up breakdown after a review
  // used to keep "all except cancelled for remaining" (0022 K5b), which silently dropped them.
  const [k5b] = await sql`select body from app.knowledge_head where title = 'Which campaigns after a performance review'`;
  expect(k5b!.body).toContain('Omit statuses, so each window counts every booking created in it, including ones cancelled later, and say so under the table.');
  expect(k5b!.body).toContain('If the user was looking at remaining bookings, say that these campaign figures count all created bookings');
  expect(k5b!.body).toContain('Leave cancelled bookings out only when the user asks, and then say the figures exclude them.');
  const texts = [
    ...(await sql`select title as name, body as text from app.knowledge_head where status = 'active'`),
    ...(await sql`select rule_key as name, coalesce(instruction, '') as text from app.business_rule_head where status = 'active'`),
    ...(await sql`select target as name, body as text from app.prompt_head`),
  ];
  expect(texts.length).toBeGreaterThan(30);
  const dropsCancelled = /all (statuses )?except "?cancelled"?|status meaning|without cancell?ed bookings by default|exclud\w* cancell?ed (bookings )?by default/i;
  for (const t of texts) expect(dropsCancelled.test(String(t.text)), String(t.name)).toBe(false);
});

test('every seeded rule and knowledge entry passes the save lint, so each stays editable', async () => {
  const rules = await sql`select rule_key, title, applies_when, instruction from app.business_rule_head where status='active'`;
  expect(rules.length).toBeGreaterThan(0);
  for (const r of rules) expect(lintRule({ title: r.title, appliesWhen: r.applies_when, instruction: r.instruction }), r.rule_key).toEqual([]);
  const entries = await sql`select title, body from app.knowledge_head where status='active'`;
  expect(entries.length).toBeGreaterThan(0);
  for (const e of entries) expect(lintKnowledge({ title: e.title, body: e.body }), e.title).toEqual([]);
});
