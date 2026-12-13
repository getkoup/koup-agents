'use client';
import type { Client, SessionInfo } from '@koup-agents/contracts';

// Only the explicit picker choice belongs to this tab. '' means all clients.
// null requires a new choice, so a lost grant can never widen a follow-up.
export function chatScope(
  session: Pick<SessionInfo, 'clientIds' | 'viewingAs'> & {user: {id: string}},
  roster: Client[], conversationId?: string,
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = () => sessionStorage,
) {
  const clients = roster.filter(c => session.clientIds.includes(c.id));
  const key = (id: string) => `ka_chat_client:${session.user.id}:${id}`;
  const current = (id: string | null) => id === '' || clients.some(c => c.id === id) ? id : null;
  function read(handoff?: string) {
    if (!conversationId || session.viewingAs) return '';
    if (handoff !== undefined) return current(handoff);
    try {
      const saved = storage().getItem(key(conversationId));
      // All clients removes the key. An existing key must hold an allowed ID.
      return saved === null ? '' : current(saved || null);
    } catch { return null; }
  }
  function remember(clientId: string, id = conversationId) {
    if (!id || session.viewingAs) return true;
    try {
      if (clientId) storage().setItem(key(id), clientId);
      else storage().removeItem(key(id));
      return true;
    } catch { return false; }
  }
  return { clients, current, read, remember };
}

/**
 * Conversation has no "last answering agent" field (see docs/NOTES-UI.md), so the chat view
 * remembers it locally to show as quiet metadata in the sidebar. Per browser, best effort.
 */
const KEY = 'ka_conv_agent';
type Map = Record<string, string>;
const listeners = new Set<() => void>();

export function readConvAgents(): Map {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Map; } catch { return {}; }
}
export function rememberConvAgent(conversationId: string, agentId: string) {
  const m = readConvAgents();
  if (m[conversationId] === agentId) return;
  m[conversationId] = agentId;
  const keys = Object.keys(m);
  if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete m[k];
  try { localStorage.setItem(KEY, JSON.stringify(m)); } catch { /* ignore */ }
  for (const l of listeners) l();
}
export function onConvAgents(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }

/** Drafts are kept per conversation (`new` for the empty chat). */
export const draftKey = (conversationId: string | undefined) => `ka_draft:${conversationId ?? 'new'}`;
export function readDraft(conversationId: string | undefined): string {
  try { return localStorage.getItem(draftKey(conversationId)) ?? ''; } catch { return ''; }
}
export function writeDraft(conversationId: string | undefined, text: string) {
  try { if (text) localStorage.setItem(draftKey(conversationId), text); else localStorage.removeItem(draftKey(conversationId)); } catch { /* ignore */ }
}

/** Until the POST succeeds, both the outgoing message and any new typing
 * belong to this draft, including when the user navigates away mid-send. */
export function pendingDraft(outgoing: string, next: string) {
  return next ? outgoing + '\n' + next : outgoing;
}

// A cancelled confirmation never reaches onPost. Keep the original draft
// visible and stored until an accepted turn actually starts posting.
export async function submitDraft({ draftKey, text, posting, setText }: {
  draftKey: string; text: string; posting: { current: { original: string; next: string } | null }; setText: (value: string) => void;
}, value: string, send: (onPost: () => void) => Promise<boolean>) {
  const ok = await send(() => {
    posting.current = { original: value, next: '' };
    setText('');
  });
  const post = posting.current;
  posting.current = null;
  if (ok) {
    // Don't clear a newer draft written by another tab.
    const stored = readDraft(draftKey);
    if (stored === (post ? pendingDraft(post.original, post.next) : text)) writeDraft(draftKey, post?.next ?? '');
    if (!post) setText('');
  } else if (post) {
    setText(pendingDraft(post.original, post.next));
  }
}

/** Cross-component signals (shortcuts). */
export const FOCUS_COMPOSER = 'ka:focus-composer';
export const focusComposer = () => window.dispatchEvent(new Event(FOCUS_COMPOSER));
