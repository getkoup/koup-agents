import { beforeAll, expect, test } from 'bun:test';
import type { KnowledgeToolEntry, ListRulesResult, SearchKnowledgeResult } from '@koup-agents/contracts';
import { runTool, serialize } from '../src/tools';
import { TOOL_SPECS } from '../src/schemas';
import { client, other, reportFixture } from './report-fixture';

// search_knowledge, get_knowledge and list_rules (W5) on the full schema in
// PGlite, through runTool and serialize as the scoped runtime role. The run's
// card is scoped to `client` only; `other` is out of scope.
let f: Awaited<ReturnType<typeof reportFixture>>;
const entry = (key: string) => `md5('kn ${key}')::uuid`;

beforeAll(async () => {
  f = await reportFixture();
  await f.setup(`
    insert into app.agent_tool values ('analyst','search_knowledge'),('analyst','get_knowledge'),('analyst','list_rules');
    insert into app.knowledge_revision(entry_id,version,client_id,title,body,tags,kind,status,origin) values
      (${entry('client')},1,'${client}','First client booking value','First quotes include tax for every booking.','{money}','fact','active','owner'),
      (${entry('other')},1,'${other}','Second client booking value','Second quotes exclude tax for every booking.','{money}','fact','active','owner'),
      (${entry('retired')},1,null,'Retired booking note','An old booking note.','{}','fact','active','owner'),
      (${entry('retired')},2,null,'Retired booking note','An old booking note.','{}','fact','retired','owner');
    insert into app.business_rule_revision(rule_key,client_id,version,kind,title,applies_when,instruction,agents,status) values
      ('answer.for_test',null,1,'answer','Test answer rule','When testing the tool','Answer briefly.','{analyst}','active'),
      ('answer.for_test','${client}',1,'answer','Client answer rule','When testing the tool','Answer in one line.','{analyst}','active'),
      ('answer.for_test','${other}',1,'answer','Other answer rule','When testing the tool','Never shown.','{analyst}','active'),
      ('answer.mother_only',null,1,'answer','Mother rule','When Mira answers','Only for Mira.','{mother}','active'),
      ('answer.switched_off',null,1,'answer','Agency rule','When testing overrides','Agency text.','{analyst}','active'),
      ('answer.switched_off','${client}',1,'answer','Agency rule','When testing overrides','Agency text.','{analyst}','retired')`);
});

const tool = async <T>(name: 'search_knowledge' | 'get_knowledge' | 'list_rules', args: Record<string, unknown>) =>
  JSON.parse(serialize(await runTool(f.tx, name, TOOL_SPECS[name].schema.parse(args)))) as T;

test('search ranks the seeded definition first and returns agency entries plus the in-scope client', async () => {
  const seeded = await tool<SearchKnowledgeResult>('search_knowledge', { query: 'collections' });
  expect(seeded.entries[0]).toMatchObject({ title: 'Expected booking value vs collections', scope: 'agency', locked: true, kind: 'definition' });
  expect(seeded.entries[0]).not.toHaveProperty('client_id');
  const value = await tool<SearchKnowledgeResult>('search_knowledge', { query: 'booking value tax', client_id: client });
  expect(value.entries.map(e => e.title)).toContain('First client booking value');
  expect(value.entries.find(e => e.title === 'First client booking value')).toMatchObject({ scope: 'client', client_id: client });
  const titles = JSON.stringify(value);
  expect(titles).not.toContain('Second client');
  expect(titles).not.toContain('Retired booking note');
  // Without client_id only agency entries come back.
  expect(JSON.stringify(await tool('search_knowledge', { query: 'booking value tax' }))).not.toContain('First client');
  expect((await tool<SearchKnowledgeResult>('search_knowledge', { query: 'booking', limit: 1 })).entries).toHaveLength(1);
  // A client outside the run's scope is refused, not silently widened.
  await expect(tool('search_knowledge', { query: 'booking', client_id: other })).rejects.toThrow(/NOT_FOUND|ACCESS_DENIED/);
});

test('get returns one in-scope entry and NOT_FOUND for missing, retired or out-of-scope ids', async () => {
  const [{ id }] = (await f.db.query<{ id: string }>(`select ${entry('client')} as id`)).rows;
  expect(await tool<KnowledgeToolEntry>('get_knowledge', { id })).toMatchObject({ id, version: 1, scope: 'client',
    client_id: client, body: 'First quotes include tax for every booking.', tags: ['money'], locked: false });
  for (const key of ['other', 'retired', 'missing']) {
    const [row] = (await f.db.query<{ id: string }>(`select ${entry(key)} as id`)).rows;
    expect(await tool('get_knowledge', { id: row!.id })).toMatchObject({ status: 'unavailable', error: { code: 'NOT_FOUND' } });
  }
  // A NOT_FOUND result leaves the transaction usable.
  expect((await tool<SearchKnowledgeResult>('search_knowledge', { query: 'collections' })).entries.length).toBeGreaterThan(0);
});

test('list_rules returns the effective rules for this agent only, with client overrides and retirements applied', async () => {
  const agency = await tool<ListRulesResult>('list_rules', {});
  expect(agency.rules.map(r => r.key).sort()).toEqual(['answer.for_test', 'answer.switched_off']);
  const scoped = await tool<ListRulesResult>('list_rules', { client_id: client });
  expect(scoped.rules).toEqual([{ key: 'answer.for_test', kind: 'answer', scope: 'client', client_id: client, version: 1,
    title: 'Client answer rule', applies_when: 'When testing the tool', instruction: 'Answer in one line.' }]);
  expect((await tool<ListRulesResult>('list_rules', { client_id: client, kind: 'calculation' })).rules).toEqual([]);
  await expect(tool('list_rules', { client_id: other })).rejects.toThrow(/NOT_FOUND|ACCESS_DENIED/);
});

test('without a grant each tool is refused', async () => {
  await f.setup(`delete from app.agent_tool where agent_id='analyst' and tool in ('search_knowledge','get_knowledge','list_rules')`);
  for (const [name, args] of [['search_knowledge', { query: 'collections' }], ['get_knowledge', { id: client }], ['list_rules', {}]] as const)
    await expect(tool(name, args)).rejects.toThrow(/ACCESS_DENIED/);
});
