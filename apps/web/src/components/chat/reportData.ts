// Everything on the report comes from cells that the person already has in this answer.
type Amount = { value: number; unit: string };
export type Point = { id: number; label: string; value: number | null; display: string };
export type Sort = { column: number; descending: boolean };
const missing = /^(?:[-–—]|n\/?a|null|not available)?$/i;
export const totalLabel = /^(?:(?:grand |overall )?totals?(?: for (?:campaigns?|ads?|ad sets?) with spend)?|all(?: clients| accounts| campaigns| services| channels| locations| days| rows)?|overall)$/i;
const identifier = /(?:^|\b)(?:id|uuid|phone|zip|code|year|rank|index|ordinal|postal|number|no\.)$|^#$/i;
const dateLabel = /^(?:\d{4}-\d\d(?:-\d\d)?|\d{1,2}[/.-]\d{1,2}(?:[/.-]\d{2,4})?|(?:\d{1,2} )?(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: \d{1,2})?(?:,? \d{4})?|(?:mon|tue|wed|thu|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?|(?:week|day|month|q)\s*\d{1,2}(?: \d{4})?)$/i;

function amount(text: string): Amount | null {
  const m = text.match(/^([+\-−]?)([$€£₹¥]?)\s*([\-−]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(%|x|×|USD|INR|CAD|GBP|EUR|AUD)?$/i);
  if (!m || (m[1] && m[3]) || (m[2] && m[5])) return null;
  const value = Number(m[4].replaceAll(',', '')) * ((m[1] && m[1] !== '+') || m[3] ? -1 : 1);
  if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER || (Math.abs(value) < 1e-12 && /[1-9]/.test(m[4]))) return null;
  return { value, unit: m[2] || m[5]?.toUpperCase() || '' };
}

export function reportData(headers: string[], cells: string[][]) {
  const rows = cells.map((_, i) => i);
  const label = headers.length > 1 && /^(?:#|rank|no\.?)$/i.test(headers[0]) ? 1 : 0;
  const last = rows.at(-1);
  const total = last !== undefined && rows.length > 1 && totalLabel.test(cells[last][label]) ? last : null;
  const body = total === null ? rows : rows.slice(0, -1);
  const columns = headers.map((name, i) => {
    const values = cells.map(row => amount(row[i]));
    const units = new Set(values.flatMap(v => v ? [v.unit] : []));
    const numeric = units.size === 1 && values.every((v, j) => v || missing.test(cells[j][i]));
    const chartable = numeric && i > label && !identifier.test(name) && body.some(j => values[j] !== null);
    return { i, name, numeric, chartable, unit: values.find(v => v)?.unit, values: values.map(v => v?.value ?? null) };
  });
  const metrics = columns.filter(c => c.chartable);
  const focus = metrics.find(c => /^(?:total|sum)\b/i.test(c.name)) ?? metrics[0];
  // Preserve empty dates so a line cannot bridge a gap or hide an incompatible value.
  const dates = columns.filter(c => c.i !== label && dateLabel.test(c.name));
  const datedValues = dates.filter(d => d.numeric);
  const across = datedValues.length >= 2 && dates.length <= 50 && datedValues.some(d => d.chartable)
    && datedValues.every(d => d.unit === datedValues[0].unit)
    && dates.every(d => d.numeric || cells.every(row => missing.test(row[d.i])));
  const down = body.length >= 2 && body.length <= 50 && body.every(i => dateLabel.test(cells[i][label]));
  const labels = cells.map(row => row[label]);
  const hasLabels = body.every(i => labels[i] && !totalLabel.test(labels[i]))
    && new Set(body.map(i => labels[i])).size === body.length;
  const compare = hasLabels && !!focus && body.length >= 2;
  const trend = hasLabels && (across || (down && !!focus));
  return { headers, cells, body, label, labels, total, columns, metrics, focus, dates, across, compare, trend };
}

export type Report = ReturnType<typeof reportData>;

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function sortedRows(data: Report, sort: Sort | null): number[] {
  if (!sort) return data.body;
  const { column, descending } = sort;
  const { values, numeric } = data.columns[column];
  return [...data.body].sort((a, b) => {
    const left = values[a], right = values[b];
    if (numeric && (left === null || right === null)) return Number(left === null) - Number(right === null);
    const diff = numeric ? Number(left) - Number(right) : natural.compare(data.cells[a][column], data.cells[b][column]);
    return descending ? -diff : diff;
  });
}

export function series(data: Report, mode: 'bars' | 'trend', metric: number, row: number): Point[] {
  if (mode === 'trend' && data.across) {
    return data.dates.map(c => ({ id: c.i, label: c.name, value: c.values[row], display: data.cells[row][c.i] || '—' }));
  }
  const column = data.columns[metric];
  const order = mode === 'bars' ? sortedRows(data, { column: metric, descending: true }) : data.body;
  return order.map(i => ({ id: i, label: data.labels[i], value: column.values[i], display: data.cells[i][metric] || '—' }));
}

// Spreadsheet exports use the displayed order, with the supplied aggregate exactly once.
// Neutralize formulas in untrusted output, retaining ordinary negative numbers.
export function exportCells(data: Report, order: number[], format: 'csv' | 'tsv') {
  function cell(input: string) {
    const value = /^[\s\u0000-\u001f]*[=+@-]/.test(input) && !amount(input.trim()) ? "'" + input : input;
    return format === 'csv' ? '"' + value.replaceAll('"', '""') + '"' : value.replace(/[\t\r\n]+/g, ' ');
  }
  const rows = data.total === null ? order : [...order, data.total];
  return [data.headers, ...rows.map(i => data.cells[i])]
    .map(row => row.map(cell).join(format === 'csv' ? ',' : '\t')).join('\r\n');
}
