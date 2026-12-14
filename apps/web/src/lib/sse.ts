import type { StreamEvent } from '@koup-agents/contracts';
import { api, apiUrl, isAuthError } from './api';

export type StreamState = 'connecting' | 'open' | 'reconnecting' | 'closed';

const EVENT_TYPES: StreamEvent['type'][] = [
  'message.created', 'run.started', 'text.delta', 'tool.started', 'tool.completed', 'route', 'run.completed', 'run.failed',
  'card.updated', 'approval.updated', 'client_group.message', 'kill_switch', 'learning.pending',
];

type Identity = { user: { id: string }; viewingAs?: { id: string }; livePort?: number };

function localSocket(url: string, port?: number): WebSocket | null {
  if (!port || !Number.isInteger(port) || port < 1 || port > 65535 || typeof WebSocket !== 'function') return null;
  const { hostname, protocol, origin } = window.location;
  // The HttpOnly cookie is host-scoped. Never change localhost to 127.0.0.1 or
  // direct a remote page (or a separate API host) to a service on its machine.
  if (protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(hostname)) return null;
  try {
    const target = new URL(url, origin);
    if (target.hostname !== hostname || target.protocol !== protocol) return null;
    target.protocol = 'ws:';
    target.port = String(port);
    return new WebSocket(target.href);
  } catch { return null; } // Disabled WebSocket support, e.g. browser policy.
}

// Only visible pages hold a connection. Take over retries from EventSource so that
// a tab cannot reconnect with another account's cookie and keep its old UI.
export function openStream(
  identity: Identity,
  path: string,
  query: Record<string, string | number | undefined>,
  onEvent: (ev: StreamEvent, id: string | null) => void,
  onState?: (s: StreamState) => void,
  onResume?: () => void,
): () => void {
  let source: EventSource | WebSocket | null = null;
  let after = query.after;
  let paused = false;
  let generation = 0;
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = 1200;
  let failedHandshakes = 0;

  function disconnect() {
    generation++;
    checking = false;
    clearTimeout(timer);
    clearTimeout(handshake);
    timer = undefined;
    const current = source;
    source = null;
    current?.close();
  }

  function hide() {
    disconnect();
    paused = true;
  }

  function retry() {
    onState?.('reconnecting');
    timer = setTimeout(() => { timer = undefined; sync(); }, retryDelay);
    retryDelay = Math.min(30_000, retryDelay * 2);
  }

  function sync() {
    if (document.hidden) { hide(); return; }
    if (source || checking || timer !== undefined) return;
    if (!paused) { connect(identity.livePort); return; }
    const attempt = generation;
    checking = true;
    void api.session().then(current => {
      if (attempt !== generation) return;
      checking = false;
      if (current.user.id !== identity.user.id || current.viewingAs?.id !== identity.viewingAs?.id) {
        window.location.reload();
        return;
      }
      connect(current.livePort);
    }, error => {
      if (attempt !== generation) return;
      checking = false;
      if (isAuthError(error)) window.location.reload();
      else retry();
    });
  }

  function receive(type: string, data: unknown, id: unknown) {
    if (id !== null && typeof id !== 'string') return;
    if (!data || typeof data !== 'object' || !('type' in data) || data.type !== type ||
        !EVENT_TYPES.includes(type as StreamEvent['type'])) return;
    if (id) after = id;
    onEvent(data as StreamEvent, id);
  }

  function connect(port?: number) {
    const url = apiUrl(path, { ...query, after });
    // Browsers may expose WebSocket but block the handshake. Fall back only
    // after a session recheck, just like any other reconnect.
    const socket = failedHandshakes < 2 ? localSocket(url, port) : null;
    const feed = socket ?? new EventSource(url, { withCredentials: true });
    source = feed;
    let openedAt: number | undefined;
    onState?.('connecting');
    feed.onopen = () => {
      if (source !== feed) return;
      clearTimeout(handshake);
      openedAt = Date.now();
      if (socket) failedHandshakes = 0;
      onState?.('open');
      if (paused) { paused = false; onResume?.(); }
    };
    const failed = () => {
      if (source !== feed) return;
      if (socket && openedAt === undefined) failedHandshakes++;
      if (openedAt !== undefined && Date.now() - openedAt >= 10_000) retryDelay = 1200;
      // A proxy restart can close EventSource permanently. Recheck the
      // session and reopen from the last cursor, including in that case.
      hide();
      retry();
    };
    feed.onerror = failed;
    if (socket) {
      handshake = setTimeout(failed, 4500);
      socket.onclose = failed;
      socket.onmessage = ({ data }) => {
        if (source !== socket || typeof data !== 'string') return;
        let frame: unknown;
        try { frame = JSON.parse(data); } catch { return; }
        if (!frame || typeof frame !== 'object' || !('event' in frame) || typeof frame.event !== 'string' ||
            !('data' in frame) || !('id' in frame)) return;
        receive(frame.event, frame.data, frame.id);
      };
    } else {
      for (const type of EVENT_TYPES) {
        feed.addEventListener(type, e => {
          if (source !== feed) return;
          const m = e as MessageEvent<string>;
          let data: unknown;
          try { data = JSON.parse(m.data); } catch { return; }
          receive(type, data, m.lastEventId || null);
        });
      }
    }
  }

  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', sync);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', sync);
    disconnect();
  };
}
