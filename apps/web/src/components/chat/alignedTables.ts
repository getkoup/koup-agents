// Keep the original spelling of numbers, including signs, grouping and trailing zeros.
const amount = /^[+−-]?[$€£₹¥]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/;
const summary = /^(?:grand totals?|totals?|all clients)$/i;
const fence = /^ {0,3}(`{3,}|~{3,})/;
const blockMarkup = /^(?: {4}| {0,3}(?:\t|[-+*#>]|\d{1,9}[.)]\s))/;
const inlineMarkup = /[`~|<>\[\]\\]/;

function plainLabel(cell: string) {
  // Only literal report labels. In particular, never introduce GFM links or inline markup.
  return /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.,()/%$€£₹¥+-]*$/u.test(cell)
    && !/www\.| {2}/i.test(cell);
}

function hasColumns(line: string) {
  return / {2}|\t/.test(line.trim());
}

function fields(line: string, tabs: boolean) {
  // Each tab is one boundary. Collapsing adjacent tabs would hide missing cells.
  return tabs ? line.split('\t').map(cell => cell.trim()) : line.trim().split(/ {2,}/);
}

function pipeRow(cells: string[]) {
  return '| ' + cells.join(' | ') + ' |';
}

function recoverReport(lines: string[], from: number, to: number) {
  // A complete daily count list can be shown as the same plain table as
  // a newly formatted reply. Never reinterpret a partial or mixed list.
  if (to - from >= 2 && lines[from].startsWith('- ')) {
    const daily = /^- ((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}|\d{4}-\d\d-\d\d): (\d+) created, (\d+) cancelled, (\d+) remaining\.?$/;
    const rows = ['| Date | Created | Cancelled | Remaining |', '| --- | ---: | ---: | ---: |'];
    for (let i = from; i < to; i++) {
      const cells = daily.exec(lines[i].trimEnd());
      if (!cells) return;
      rows.push(pipeRow(cells.slice(1)));
    }
    const newline = lines[from].endsWith('\r\n') ? '\r\n' : '\n';
    lines[from] = rows.join(newline) + (lines[to-1].endsWith('\n') ? newline : '');
    lines.fill('',from+1,to);
    return;
  }
  // Leave Markdown paragraphs alone, including multiline inline code and list continuations.
  for (let i = from; i < to; i++) {
    if (blockMarkup.test(lines[i]) || inlineMarkup.test(lines[i])) return;
  }

  let start = from;
  let end = to;
  while (start < end && !hasColumns(lines[start])) start++;
  while (end > start && !hasColumns(lines[end - 1])) end--;
  if (end - start < 3 || lines[start].startsWith(' ')) return;
  // A numeric trailing line may be another row that lost its spacing.
  const hasNote = end < to;
  if (hasNote && /\d%?$/.test(lines[end].trimEnd())) return;

  const tabs = lines[start].includes('\t');
  const header = fields(lines[start], tabs);
  const pair = header.length === 2 && /^(client|account|service|day|date|week|month|channel|campaign|ad set|ad|source)s?$/i.test(header[0]);
  if ((!pair && header.length < 3) || !header.every(cell => plainLabel(cell) && (/\p{L}/u.test(cell) || /^\d{4}-\d\d-\d\d$/.test(cell)))) return;

  function dataRow(line: string) {
    if (line.includes('\t') !== tabs) return null;
    const cells = fields(line, tabs);
    return cells.length === header.length && plainLabel(cells[0]) && cells.slice(1).every(cell => amount.test(cell))
      ? cells : null;
  }

  const rows = [pipeRow(header), pipeRow(header.map(() => '---'))];
  for (let i = start + 1; i < end; i++) {
    const cells = dataRow(lines[i]);
    if (!cells) return; // Never convert just the valid prefix of a ragged report.
    rows.push(pipeRow(cells));
  }

  // Some saved replies put a blank line before a standalone rollup.
  const next = lines[end + 1];
  if (!hasNote && !lines[end]?.trim() && next && !/^\s/.test(next) && !lines[end + 2]?.trim()) {
    const total = dataRow(next);
    if (total && summary.test(total[0])) {
      rows.push(pipeRow(total));
      end += 2;
    }
  }

  // GFM consumes following paragraph lines as more rows unless separated by a blank.
  const newline = lines[start].endsWith('\r\n') ? '\r\n' : '\n';
  const trailing = lines[end - 1].endsWith('\n') ? newline : '';
  lines[start] = (start > from ? newline : '') + rows.join(newline) + trailing + (hasNote ? newline : '');
  lines.fill('', start + 1, end);
}

/** Recover only unambiguous numeric reports in plain text outside fenced code. */
export function normalizeAlignedTables(text: string): string {
  if (!text.includes('\n') || !/ {2}|\t| created, \d+ cancelled, /.test(text)) return text;
  // Raw HTML code blocks can span blank paragraphs. Leave those messages alone.
  if (/^ {0,3}<(?:!--|(?:pre|code|script|style|textarea)\b)/im.test(text)) return text;
  const lines = text.split(/(?<=\n)/);
  let marker = '';
  let start = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = fence.exec(line);
    if (marker) {
      if (match?.[1].startsWith(marker) && !line.slice(match[0].length).trim()) marker = '';
    } else {
      if (!match && line.trim()) continue;
      if (i - start >= 2) recoverReport(lines, start, i);
      marker = match?.[1] ?? '';
    }
    start = i + 1;
  }
  if (lines.length - start >= 2) recoverReport(lines, start, lines.length);
  return lines.join('');
}
