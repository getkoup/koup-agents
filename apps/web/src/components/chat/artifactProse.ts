import { normalizeAlignedTables } from './alignedTables';
import type { Selection } from './workspaceModel';

const fence = /^ {0,3}(`{3,}|~{3,})/;
const heading = /^ {0,3}#{1,6}\s/;
const indented = /^(?: {4,}|\t)\S/;
const divider = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;

function unquote(line: string) {
  return line.replace(/^(?: {0,3}>[ \t]?)+/, '');
}

function tableAt(lines: string[], i: number) {
  if (!lines[i].includes('|') || !lines[i + 1]?.includes('|')) return false;
  return divider.test(unquote(lines[i + 1]).trim());
}

// A few headings, an inline code span or a list of suggestions are still conversation.
function substantialDocument(text: string, lines: string[]) {
  return (text.length >= 800 && lines.filter(line => heading.test(line)).length >= 2)
    || (text.length >= 2400 && text.split(/\n\s*\n/, 4).length === 4);
}

/** Successful tool reports are eligible independently of their written answer. */
export function isArtifactContent(text: string) {
  const normalized = normalizeAlignedTables(text);
  const lines = normalized.split(/\r?\n/);
  return lines.some((line, i) => fence.test(unquote(line)) || tableAt(lines, i)
    || (indented.test(line) && (!i || !lines[i - 1].trim())))
    || substantialDocument(normalized, lines);
}

// Legacy upload answers inferred queue status from ad activity. Only the tracker
// can establish that status. Never reproduce the inference as a chat summary.
export function isHistoricalUpload(selection?: Selection) {
  return !!selection?.historical && selection.kind === 'tasks' && !selection.hideDeck;
}

export const uploadSummary = 'The upload tracker uses Agent 1 task status to show pending uploads, linked files and tasks that need attention.';

function tableSummary(header: string, rows: number) {
  const [group, ...columns] = unquote(header).split('|').map(cell => cell.replace(/[*`]/g, '').trim()).filter(Boolean);
  const metrics = columns.filter(label => /^(?:bookings|leads|spend|revenue|sales|uploads|files|tasks|contacts|clicks|impressions)$/i.test(label));
  if (metrics.length && /^(?:client|account|source|service|status|campaign|ad set|ad|day|week|date|month|stage|channel)$/i.test(group)) {
    const measures = new Intl.ListFormat('en').format(metrics.slice(0, 3)).toLowerCase();
    return 'Here’s the breakdown of ' + measures + ' by ' + group.toLowerCase() + '.';
  }
  if (!rows) return 'The table has column headings but no data rows.';
  return 'I’ve put the results in a table with ' + (rows === 1 ? 'one row' : rows + ' rows') + '.';
}

/** Keep complete lines on both sides of every table and snippet, including
 * caveats written immediately after a table without a separating blank line. */
export function artifactProse(text: string, live = false) {
  const lines = normalizeAlignedTables(text).split(/\r?\n/);
  const prose: string[] = [];
  const codeSummary = live ? 'Writing the code…' : 'You can review and copy the code in the snippet.';
  let summary = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = fence.exec(unquote(line))?.[1];
    if (marker) {
      while (++i < lines.length) {
        const candidate = unquote(lines[i]);
        const closing = fence.exec(candidate);
        if (closing?.[1].startsWith(marker) && !candidate.slice(closing[0].length).trim()) break;
      }
      summary ||= codeSummary;
    } else if (tableAt(lines, i)) {
      const start = ++i;
      while (lines[i + 1]?.includes('|')) i++;
      summary ||= live ? 'Preparing the table…' : tableSummary(line, i - start);
    } else if (indented.test(line) && (!i || !lines[i - 1].trim())) {
      while (lines[i + 1] !== undefined && (!lines[i + 1].trim() || /^(?: {4}|\t)/.test(lines[i + 1]))) i++;
      summary ||= codeSummary;
    } else {
      prose.push(line);
      continue;
    }
    prose.push('');
  }

  const body = prose.join('\n').trim().replace(/\n{3,}/g, '\n\n');
  const onlyTitle = !body || prose.map(unquote).every(line => !line.trim() || heading.test(line) || /^\s*---+\s*$/.test(line));
  if (summary && onlyTitle) return { text: summary, generated: true };
  if (substantialDocument(body, prose)) {
    const intro = prose.filter(line => !heading.test(line)).join('\n').trim().split(/\n\s*\n/, 1)[0] || body;
    return { text: intro.length > 600 ? intro.slice(0, 600).replace(/\s+\S*$/, '') + '…' : intro, generated: false };
  }
  return { text: body, generated: false };
}
