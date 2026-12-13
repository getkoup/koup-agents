import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { AccessLevel, User } from '@koup-agents/contracts';
import { ZodError, type ZodTypeAny, type z } from 'zod';
import { agentLevels, loadUser, userClientIds } from '../access.ts';
import { livePort } from './live.ts';
import type { Config } from '../config.ts';
import { db } from '../db.ts';
import { bad, HttpError, log, isUuid } from '../util.ts';

export const COOKIE = 'ka_session';
const MAX_AGE = 7 * 24 * 3600;
const b64u = (s: string | Buffer) => Buffer.from(s).toString('base64url');

export function signSession(secret: string, userId: string, at = Date.now()): string {
  const payload = b64u(`${userId}.${at}`);
  return `${payload}.${b64u(createHmac('sha256', secret).update(payload).digest())}`;
}

export function verifySession(secret: string, cookie: string, now = Date.now()): string | null {
  const [payload, sig] = cookie.split('.');
  if (!payload || !sig || !secret) return null;
  const expected = createHmac('sha256', secret).update(payload).digest();
  let given: Buffer;
  try { given = Buffer.from(sig, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [userId, ms] = Buffer.from(payload, 'base64url').toString().split('.');
  const issued = Number(ms);
  if (!userId || !Number.isFinite(issued) || now - issued > MAX_AGE * 1000 || issued > now + 60_000) return null;
  return userId;
}

export const sessionCookie = (value: string): string => `${COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`;
export const clearCookie = (): string => `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;

export function readCookie(req: Request, name: string): string | null {
  const h = req.headers.get('cookie');
  if (!h) return null;
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export interface Ctx {
  req: Request;
  url: URL;
  params: Record<string, string>;
  cfg: Config;
  server: { requestIP(req: Request): { address: string } | null; timeout(req: Request, s: number): void };
  /** Set by the router for authenticated routes. */
  user: User;
  /** The authenticated owner, only while viewing another person's account. */
  viewer?: User;
  previewId?: string;
  setCookie: string | null;
  body<S extends ZodTypeAny>(schema: S): Promise<z.infer<S>>;
}

export const json = (data: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });

export function errorResponse(e: unknown): Response {
  if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
  if (e instanceof ZodError) {
    const msg = e.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ');
    return json({ error: { code: 'invalid', message: msg } }, 400);
  }
  log('api', `unhandled: ${(e as Error)?.stack ?? String(e)}`);
  return json({ error: { code: 'internal', message: 'Something went wrong.' } }, 500);
}

export async function readBody<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  const text = await req.text();
  if (text.length > 100_000) throw bad('Body is too large.');
  let raw: unknown = {};
  if (text.trim()) { try { raw = JSON.parse(text); } catch { throw bad('Body is not valid JSON.'); } }
  return schema.parse(raw);
}

type Principal = Pick<Ctx, 'user' | 'viewer' | 'previewId'>;

export async function identity(req: Request, cfg: Config): Promise<Principal | null> {
  const cookie = readCookie(req, COOKIE);
  const signed = cookie && verifySession(cfg.sessionSecret, cookie);
  if (!signed) return null;
  const principal = await loadPrincipal(signed);
  // A revoked preview must not fall through to anonymous profile selection.
  if (!principal && signed.includes(':')) throw new HttpError('unauthenticated', 'This preview has ended.');
  return principal;
}

async function loadPrincipal(signed: string): Promise<Principal | null> {
  const parts = signed.split(':');
  const [principalId, targetId, previewId] = parts;
  if (!isUuid(principalId)) return null;
  const principal = await loadUser(db(), principalId);
  if (!principal?.active || principal.role === 'system') return null;
  if (parts.length === 1) return { user: principal };
  // Older owner:target cookies have no revocable server-side preview.
  if (parts.length !== 3 || !principal.canKillSwitch || !isUuid(targetId) || !isUuid(previewId)) return null;
  const [current] = await db()`select 1 from app.support_preview
    where owner_id=${principal.id} and user_id=${targetId} and id=${previewId}`;
  if (!current) return null;
  const target = await loadUser(db(), targetId);
  return target?.active && !target.canKillSwitch && target.role !== 'system' && target.role !== 'owner'
    ? { user: target, viewer: principal, previewId } : null;
}

export async function adminCanAssign(q: import('../db.ts').Q): Promise<boolean> {
  const [o] = await q`select admin_can_assign from app.owner_options where singleton`;
  return o?.admin_can_assign === true;
}

export async function sessionInfo(cfg: Config, user: User, previewId?: string) {
  const q = db();
  const [p] = previewId ? [] : await q`select persona_name as name, persona_instructions as instructions, persona_style as style from app.app_user where id=${user.id}`;
  const levels = await agentLevels(q, user.id);
  levels.front = Math.max(levels.front,1) as AccessLevel;
  const [group] = await q`select app_private.tool_allowed(${user.id}, 'client_liaison', 'read_client_group') as can_read,
    app_private.tool_allowed(${user.id}, 'client_liaison', 'post_to_client_group') as can_post`;
  levels.liaison = !group?.can_read ? 0 : group.can_post ? 2 : 1;
  return { user, livePort: previewId ? undefined : livePort(cfg), agentLevels: levels, clientIds: await userClientIds(q, user.id), persona: p,
    adminCanAssign: user.canAdmin && await adminCanAssign(q),
    ...(previewId ? { viewingAs: { id: user.id, displayName: user.displayName, previewId } } : {}) };
}

/** Client ids the user may see in lists and detail views under the effective account. */
export async function visibleIds(user: User): Promise<string[]> {
  return userClientIds(db(), user.id);
}

export function corsHeaders(cfg: Config, req: Request): Record<string, string> {
  const origin = req.headers.get('origin');
  if (origin && cfg.corsOrigins.includes(origin)) {
    return { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', vary: 'Origin',
      'access-control-allow-headers': 'content-type, last-event-id', 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE, OPTIONS' };
  }
  return {};
}

// ---- SSE -------------------------------------------------------------------------------------------------------------

export interface SseSink {
  close(): void;
  send(id: string | number | null, event: string, data: unknown): void;
  closed(): boolean;
}

// The local web app and streams share the HTTP/1.1 origin. Reserve two connections
// for page loads and API calls even when several windows (or older tabs) stay open.
// Rotate the oldest stream via normal EventSource reconnect, never cancel a run.
const streamsBySession = new Map<string, Set<() => void>>();
const STREAM_LIMIT = 4;
function trackStream(req: Request, close: () => void) {
  const session = readCookie(req, COOKIE);
  if (!session) return;
  const key = createHash('sha256').update(session).digest('hex');
  const current = streamsBySession.get(key) ?? new Set<() => void>();
  streamsBySession.set(key, current);
  current.add(close);
  if (current.size > STREAM_LIMIT) current.values().next().value?.();
  return () => {
    current.delete(close);
    if (!current.size) streamsBySession.delete(key);
  };
}

export type StreamSetup = (sink: SseSink) => Promise<() => void> | (() => void);

/** Only a regular session may subscribe. Recheck the principal during the stream. */
export function authenticatedStream(ctx: Ctx, setup: StreamSetup): StreamSetup {
  const cookie = readCookie(ctx.req, COOKIE) ?? '';
  const signed = verifySession(ctx.cfg.sessionSecret, cookie);
  if (!signed) throw new HttpError('unauthenticated', 'Please sign in.');
  const issued = Number(Buffer.from(cookie.split('.')[0]!, 'base64url').toString().split('.')[1]);
  if (ctx.viewer) throw new HttpError('forbidden', 'Live updates are unavailable in preview.');
  return guardSubscription(setup, issued + MAX_AGE * 1000, async () => {
    const current = await loadPrincipal(signed);
    return current?.user.id === ctx.user.id && !current.viewer;
  });
}

export function guardSubscription(setup: StreamSetup, expires: number, valid: () => Promise<boolean>, interval = 15_000): StreamSetup {
  return async sink => {
    if (expires <= Date.now()) { sink.close(); return () => {}; }
    let stopped = false, checking = false;
    const expiry = setTimeout(() => sink.close(), expires - Date.now());
    const poll = setInterval(async () => {
      if (checking || stopped || sink.closed()) return;
      checking = true;
      try { if (!await valid() && !stopped) sink.close(); }
      catch { if (!stopped) sink.close(); }
      finally { checking = false; }
    }, interval);
    const stop = () => { stopped = true; clearTimeout(expiry); clearInterval(poll); };
    try {
      const cleanup = await setup({
        ...sink,
        send(id, type, data) {
          if (stopped || sink.closed()) return;
          if (Date.now() >= expires) { sink.close(); return; }
          sink.send(id, type, data);
        },
      });
      return () => { stop(); cleanup(); };
    } catch (cause) { stop(); throw cause; }
  };
}

/** Open an SSE response. `setup` returns a cleanup function; it runs when the client goes away. */
export function sse(req: Request, setup: StreamSetup, extra: Record<string, string> = {}): Response {
  const enc = new TextEncoder();
  let cleanup: (() => void) | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;
  let isClosed = false;
  let close: () => void;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let untrack: (() => void) | undefined;
      close = () => {
        if (isClosed) return;
        isClosed = true;
        req.signal.removeEventListener('abort', close);
        untrack?.();
        if (ping) clearInterval(ping);
        try { cleanup?.(); } catch { /* ignore */ }
        try { controller.close(); } catch { /* already closed */ }
      };
      if (req.signal.aborted) { close(); return; }
      req.signal.addEventListener('abort', close);
      untrack = trackStream(req, close);
      const sink: SseSink = {
        close,
        closed: () => isClosed,
        send(id, event, data) {
          if (isClosed) return;
          try { controller.enqueue(enc.encode(`${id !== null ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { close(); }
        },
      };
      controller.enqueue(enc.encode(': open\nretry: 1200\n\n'));
      ping = setInterval(() => { try { controller.enqueue(enc.encode(': ping\n\n')); } catch { close(); } }, 15_000);
      try { cleanup = await setup(sink); if (isClosed) cleanup?.(); } catch (e) { log('sse', `setup failed: ${(e as Error).message}`); close(); }
    },
    cancel() { close(); },
  });
  return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive', ...extra } });
}
