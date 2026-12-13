import type { Client } from '@koup-agents/contracts';

export function searchClients(clients: Client[], query: string) {
  const term = query.trim().toLowerCase();
  const list = term ? clients.filter(c => c.name.toLowerCase().includes(term) ||
    String(c.ordinal) === term.replace(/^#/, '')) : clients;
  return { list, unique: term && list.length === 1 ? list[0] : undefined };
}

// A quoted argument in /brief, /schedule or /dashboard is an explicit target.
// Try literal names first, including punctuation and unmatched apostrophes.
export function exactClients(title: string, clients: Client[]) {
  const literal = title.trim().toLowerCase();
  const exact = clients.filter(c => c.name.toLowerCase() === literal);
  if (exact.length) return exact;
  const value = literal.match(/^(["'])(.+)\1$/)?.[2] ?? literal.match(/^[“‘](.+)[”’]$/)?.[1] ?? literal;
  return clients.filter(c => c.name.toLowerCase() === value || c.id === value || String(c.ordinal) === value.replace(/^#/, ''));
}

// Keep a separator where a quotation was, so the words on its two sides
// cannot become one client name. Apostrophes inside words aren't quotes.
export function unquoted(input: string) {
  return input.replace(/^\s*>[^\n]*|```[\s\S]*?```|`[^`]*`|“[^”]*”|‘[\s\S]*?’(?![\p{L}\p{N}])|"(?:\\.|[^"\\])*"|(?<![\p{L}\p{N}])'[\s\S]*?'(?![\p{L}\p{N}])/gmu, ' \0 ');
}

const words = (text: string): string[] => text.normalize('NFC').toLowerCase().match(/\0|#\d+|[\p{L}\p{M}\p{N}_]+/gu) ?? [];

/** Only the requester's assigned clients may be passed in. Prefer a full
 * name over a shorter name inside it, but keep ties and separate mentions. */
export function mentionedClients(input: string, clients: Client[]) {
  const tokens = words(unquoted(input));
  const names = clients.map(client => ({ client, parts: words(client.name) }));
  const found = new Set<Client>();
  let end = 0;
  for (let i = 0; i < tokens.length; i++) {
    const hits = names.filter(({ client, parts }) => tokens[i] === '#' + client.ordinal ||
      parts.length && parts.every((word, k) => tokens[i + k] === word));
    if (!hits.length) continue;
    const length = ({ parts }: typeof hits[number]) => tokens[i].startsWith('#') ? 1 : parts.length;
    const longest = Math.max(...hits.map(length));
    if (i + longest <= end) continue;
    end = i + longest;
    for (const hit of hits) if (length(hit) === longest) found.add(hit.client);
  }
  return [...found];
}
