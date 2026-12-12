import { VIEW_BY_NAME, VIEWS, type Col } from './catalog';
import { callFn, type Tx } from './db';
import { ToolError } from './errors';
import { maskDigits } from '@koup-agents/db';

const MAX_CHARS = 20_000;
const DAY_MS = 86_400_000;

export interface QueryArgs {
  view: string; columns?: string[]; filters?: { column: string; op: string; value?: unknown }[]; group_by?: string[];
  aggregates?: { fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; column?: string; as: string }[];
  order_by?: { column: string; dir: 'asc' | 'desc' }[]; limit?: number; offset?: number;
}

const q = (id: string) => `"${id}"`;
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const isTimestamp = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(v) && !Number.isNaN(Date.parse(v));

function col(view: string, name: string): Col {
  const c = VIEW_BY_NAME.get(view)!.columns.find((x) => x.name === name);
  if (!c) throw new ToolError('INVALID', `Unknown column ${name} in view ${view}. Use describe_data.`);
  return c;
}

function bind(c: Col, v: unknown, params: unknown[]): string {
  const bad = () => new ToolError('INVALID', `Value for ${c.name} must be a ${c.type}.`);
  let out: string;
  switch (c.type) {
    case 'uuid': if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/i.test(v)) throw bad(); out = v; break;
    case 'date': if (!isDate(v)) throw bad(); out = v; break;
    case 'timestamptz': if (!isTimestamp(v)) throw bad(); out = v; break;
    case 'numeric': case 'int': if (typeof v !== 'number' || !Number.isFinite(v)) throw bad(); out = String(v); break;
    case 'bool': if (typeof v !== 'boolean') throw bad(); out = String(v); break;
    default: if (typeof v !== 'string' || v.length > 500) throw bad(); out = v;
  }
  params.push(out);
  return `$${params.length}::${c.type === 'text[]' ? 'text' : c.type}`;
}

export function buildQuery(a: QueryArgs): { sql: string; params: unknown[]; select: Col[]; clientId: string | null; limit: number } {
  const view = VIEW_BY_NAME.get(a.view);
  if (!view) throw new ToolError('INVALID', `Unknown view ${a.view}. Views: ${VIEWS.map((v) => v.name).join(', ')}.`);
  const params: unknown[] = [];
  const where: string[] = [];
  let clientId: string | null = null;
  let dateRange: [string, string] | null = null;

  for (const f of a.filters ?? []) {
    const c = col(a.view, f.column);
    const ref = q(c.name);
    const arr = c.type === 'text[]';
    switch (f.op) {
      case 'eq': case 'neq': case 'lt': case 'lte': case 'gt': case 'gte': {
        if (f.value === undefined || f.value === null) throw new ToolError('INVALID', `Filter on ${c.name} needs a value (use is_null for null).`);
        if (arr && f.op !== 'eq' && f.op !== 'neq') throw new ToolError('INVALID', `tags only supports eq, neq, in and is_null.`);
        const sym = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' }[f.op]!;
        const p = bind(c, f.value, params);
        where.push(arr ? `${f.op === 'neq' ? 'not ' : ''}(${p} = any (${ref}))` : `${ref} ${sym} ${p}`);
        if (c.name === 'client_id' && f.op === 'eq') clientId = String(f.value);
        break;
      }
      case 'in': {
        if (!Array.isArray(f.value) || f.value.length === 0 || f.value.length > 100) throw new ToolError('INVALID', `in needs an array of 1 to 100 values.`);
        const ps = f.value.map((v) => bind({ ...c, type: arr ? 'text' : c.type }, v, params));
        where.push(arr ? `${ref} && array[${ps.join(', ')}]::text[]` : `${ref} in (${ps.join(', ')})`);
        break;
      }
      case 'between': {
        if (!Array.isArray(f.value) || f.value.length !== 2 || arr) throw new ToolError('INVALID', `between needs [from, to].`);
        const [lo, hi] = f.value as [unknown, unknown];
        if ((c.type === 'date' || c.type === 'timestamptz') && isTimestamp(lo) && isTimestamp(hi)) {
          const span = (Date.parse(hi) - Date.parse(lo)) / DAY_MS;
          if (!(span >= 0)) throw new ToolError('INVALID', `between: to must not be before from.`);
          if (c.name === 'date_added') dateRange = [lo, hi];
          const p1 = bind(c, lo, params);
          if (c.type === 'timestamptz' && isDate(hi)) {
            // A date-only upper bound includes that whole day.
            params.push(hi); where.push(`${ref} >= ${p1} and ${ref} < $${params.length}::date + 1`);
          } else {
            where.push(`${ref} between ${p1} and ${bind(c, hi, params)}`);
          }
        } else if (c.type === 'numeric' || c.type === 'int') {
          where.push(`${ref} between ${bind(c, lo, params)} and ${bind(c, hi, params)}`);
        } else throw new ToolError('INVALID', `between on ${c.name} needs two ${c.type} values.`);
        break;
      }
      case 'is_null': where.push(`${ref} is null`); break;
      default: throw new ToolError('INVALID', `Unknown operator ${f.op}.`);
    }
  }

  if (view.requires.includes('client_id') && !clientId) throw new ToolError('INVALID', `View ${view.name} requires an eq filter on client_id.`);
  if (view.requires.includes('date_range')) {
    if (!dateRange) throw new ToolError('INVALID', `View ${view.name} requires a between filter on date_added.`);
    const span = (Date.parse(dateRange[1]) - Date.parse(dateRange[0])) / DAY_MS;
    if (span > 92) throw new ToolError('LIMIT', 'The date_added range may span at most 92 days.');
  }

  // Select list.
  const aggs = a.aggregates ?? [];
  const groups = a.group_by ?? [];
  const select: Col[] = [];
  const parts: string[] = [];
  let groupSql = '';
  if (aggs.length || groups.length) {
    for (const g of groups) { const c = col(a.view, g); select.push(c); parts.push(q(c.name)); }
    for (const x of a.columns ?? []) if (!groups.includes(x)) throw new ToolError('INVALID', 'With group_by or aggregates, columns must be listed in group_by.');
    const used = new Set<string>(groups);
    for (const g of aggs) {
      if (used.has(g.as)) throw new ToolError('INVALID', `Duplicate output name ${g.as}.`);
      used.add(g.as);
      if (g.fn === 'count' && !g.column) { parts.push(`count(*) as ${q(g.as)}`); select.push({ name: g.as, type: 'numeric', description: '' }); continue; }
      if (!g.column) throw new ToolError('INVALID', `${g.fn} needs a column.`);
      const c = col(a.view, g.column);
      if ((g.fn === 'sum' || g.fn === 'avg') && c.type !== 'numeric' && c.type !== 'int') throw new ToolError('INVALID', `${g.fn} needs a numeric column.`);
      if (c.type === 'text[]' || c.type === 'bool' || (c.type === 'uuid' && g.fn !== 'count')) throw new ToolError('INVALID', `${g.fn} does not apply to ${c.name}.`);
      parts.push(`${g.fn}(${g.fn === 'count' ? 'distinct ' : ''}${q(c.name)}) as ${q(g.as)}`);
      select.push({ name: g.as, type: g.fn === 'count' || g.fn === 'sum' || g.fn === 'avg' ? 'numeric' : c.type, description: '', freeText: c.freeText });
    }
    if (groups.length) groupSql = ` group by ${groups.map((g) => q(g)).join(', ')}`;
  } else {
    for (const n of a.columns?.length ? a.columns : view.columns.map((x) => x.name)) { const c = col(a.view, n); select.push(c); parts.push(q(c.name)); }
  }

  let orderSql = '';
  if (a.order_by?.length) {
    const names = new Set(select.map((s) => s.name));
    orderSql = ' order by ' + a.order_by.map((o) => {
      if (!names.has(o.column)) throw new ToolError('INVALID', `order_by column ${o.column} must be in the output.`);
      return `${q(o.column)} ${o.dir === 'desc' ? 'desc' : 'asc'}`;
    }).join(', ');
  }
  const offset = a.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) throw new ToolError('INVALID', 'Unsupported offset.');
  if (offset && !orderSql) throw new ToolError('INVALID', 'Choose a stable order_by with a unique tie-breaker before paging.');
  const limit = Math.min(a.limit ?? 100, 500);
  const sql = `select ${parts.join(', ')} from koup_data.${q(view.name)}${where.length ? ` where ${where.join(' and ')}` : ''}${groupSql}${orderSql} limit ${limit + 1}${offset ? ` offset ${offset}` : ''}`;
  return { sql, params, select, clientId, limit };
}

function shape(v: unknown, c: Col): unknown {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return c.type === 'date' ? v.toISOString().slice(0, 10) : v.toISOString();
  if (c.type === 'numeric' || c.type === 'int') return typeof v === 'string' || typeof v === 'bigint' ? Number(v) : v;
  if (typeof v === 'string' && c.freeText) return maskDigits(v);
  return v;
}

/** Applies the 20,000 character cap by trimming trailing rows. */
export function capRows<T extends { rows: unknown[][] }>(obj: T & { truncated?: boolean }): T & { truncated: boolean } {
  const out = { ...obj, truncated: obj.truncated ?? false } as T & { truncated: boolean };
  while (out.rows.length > 0 && JSON.stringify(out).length > MAX_CHARS) { out.rows = out.rows.slice(0, Math.floor(out.rows.length * 0.8)); out.truncated = true; }
  return out;
}

export async function requireClientInScope(tx: Tx, clientId: string): Promise<void> {
  // Out of scope looks exactly like unknown (NOT_FOUND), never ACCESS_DENIED.
  await callFn(tx, 'client_info', { client_id: clientId });
}

export async function queryData(tx: Tx, a: QueryArgs) {
  const b = buildQuery(a);
  if (b.clientId) await requireClientInScope(tx, b.clientId);
  const rows = await tx.unsafe(b.sql, b.params as never[]);
  const truncated = rows.length > b.limit;
  const data = rows.slice(0, b.limit).map((r) => b.select.map((c) => shape((r as Record<string, unknown>)[c.name], c)));
  const result = capRows({ columns: b.select.map(c => c.name), rows: data, row_count: data.length, truncated, nextOffset: null as number | null });
  result.row_count = result.rows.length;
  if (result.truncated && a.order_by?.length && result.row_count) {
    const next = (a.offset ?? 0) + result.row_count;
    if (next <= 1_000_000) result.nextOffset = next;
  }
  return result;
}
