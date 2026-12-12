import { expect, test } from 'bun:test';
import { entityRecords, type TransactionSql } from '@koup-agents/db';

const clientId = '00000000-0000-4000-8000-000000000012';
const id = '00000000-0000-4000-8000-000000000013';
const scope = { clientId, from: '2026-12-01', to: '2026-12-07', offset: 0, limit: 1 };
const timestamp = new Date('2026-12-02T12:34:56Z');

// Capture nested tagged fragments separately from bound parameters. No database or network.
function fixture(rows: unknown[] = []) {
  const queries: string[] = [];
  const params: unknown[] = [];
  function tag(strings: TemplateStringsArray, ...values: unknown[]) {
    let sql = strings[0];
    values.forEach((v, i) => {
      if (typeof v === 'object' && v && 'sql' in v) sql += v.sql;
      else { params.push(v); sql += '?'; }
      sql += strings[i + 1];
    });
    return { sql, then(resolve: (r: unknown[]) => void) { queries.push(sql); resolve(rows); } };
  }
  return { tx: tag as unknown as TransactionSql, queries, params };
}

test('invalid filters fail before any read', async () => {
  const { tx, queries } = fixture();
  const cases: Partial<Parameters<typeof entityRecords>[1]>[] = [
    { parentKind: 'ad' }, { parentId: id }, { parentKind: 'campaign', parentId: id, entity: 'contact' },
    { source: 'DM' }, { matchName: 'Foo' }, { recordId: 'invalid' }, { day: '2026-12-08' },
    { day: '2026-02-29' }, { entity: 'ad', day: scope.to }, { entity: 'campaign', matchName: ' ' },
    { entity: 'ad_set', matchName: 'Foo', recordId: id }, { offset: -1 }, { limit: 0 },
  ];
  for (const filters of cases) await expect(entityRecords(tx, { ...scope, entity: 'lead', ...filters })).rejects.toThrow();
  const unknownFilter = { ...scope, entity: 'lead' as const, campaign: id };
  await expect(entityRecords(tx, unknownFilter)).rejects.toThrow('Unsupported record filter');
  expect(queries).toHaveLength(0);
});

test('form events filter by the exact parent and UTC day with stable paging and no contact lookup', async () => {
  const row = { id, occurred_at: timestamp, campaign: 'Offer 5551234', city: 'test@example.com' };
  for (const parentKind of ['ad', 'ad_set', 'campaign'] as const) {
    const { tx, queries, params } = fixture([row, row]);
    const page = await entityRecords(tx, { ...scope, offset: 5, entity: 'lead', day: scope.to, parentKind, parentId: id });
    expect(page).toMatchObject({ offset: 5, nextOffset: 6, rows: [{ id, kind: 'lead' }] });
    expect(page.rows).toHaveLength(1);
    expect(JSON.stringify(page)).toContain(timestamp.toISOString());
    expect(JSON.stringify(page)).not.toMatch(/5551234|test@example/);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain(`and l.${parentKind}_id=?`);
    expect(queries[0]).toContain("::date+1)::timestamp at time zone 'UTC'");
    expect(queries[0]).not.toMatch(/contacts|ad_daily/);
    expect(params.filter(p => p === scope.to)).toHaveLength(2);
    expect(params).toContain(id);
  }
});

test('contact first-touch IDs survive masking while service, tags and source are masked', async () => {
  const { tx, queries, params } = fixture([{ id, created_at: timestamp, booked: timestamp, source: '5551234',
    tags: ['a@example.org'], service: 'Tint 5551234', first_touch_meta_campaign_id: '123456789012345' }]);
  const page = await entityRecords(tx, { ...scope, entity: 'contact', recordId: id, source: 'unknown' });
  expect(page.nextOffset).toBeNull();
  expect(JSON.stringify(page)).toContain('123456789012345');
  expect(JSON.stringify(page)).toContain('Tint [number]');
  expect(JSON.stringify(page)).not.toMatch(/5551234|a@example/);
  expect(queries[0]).toContain("coalesce(nullif(c.source,''),'unknown')=?");
  expect(queries[0]).toContain('and c.id=?');
  expect(queries[0]).toContain('b.client_id=c.client_id and b.contact_id=c.id');
  expect(params).toContain('unknown');
});

test('advertising lookup checks uniqueness before paging and preserves identifiers and metrics', async () => {
  for (const entity of ['campaign', 'ad_set', 'ad'] as const) {
    const { tx, queries, params } = fixture([{ id, external_id: '1234567890123', name: 'Promo 5551234',
      impressions: '89012345', reported_leads: '12', last_spend: scope.to }]);
    const page = await entityRecords(tx, { ...scope, entity, matchName: '  1234567890123  ' });
    expect(page.rows[0]).toMatchObject({ id, kind: entity, externalId: '1234567890123', title: 'Promo [number]' });
    expect(JSON.stringify(page)).toContain('89012345');
    expect(queries).toHaveLength(1);
    expect(queries[0]).toMatch(/count\(\*\) over \(\)[\s\S]*where matches=1[\s\S]*limit/);
    expect(queries[0]).toContain('lower(btrim(e.name))=lower(?) or lower(btrim(e.external_id))=lower(?)');
    expect(queries[0]).toContain(`p.${entity}_id=any(array(select id from chosen))`);
    expect(queries[0]).toContain('sum(p.reported_leads)');
    expect(queries[0]).not.toContain('koup_data.leads');
    expect(params).toContain('1234567890123');
  }
});
