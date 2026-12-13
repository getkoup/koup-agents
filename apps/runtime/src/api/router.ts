import { recheckBriefs } from '../briefs.ts';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Dispatcher } from '../dispatcher.ts';
import type { Config } from '../config.ts';
import type { SafetyGate } from '../gate/gate.ts';
import { forbidden, HttpError } from '../util.ts';
import { audit } from '../audit.ts';
import { db } from '../db.ts';
import type { Server } from 'bun';
import { LiveStream, livePort } from './live.ts';
import { authenticatedStream, clearCookie, COOKIE, readCookie, sse, corsHeaders, identity, errorResponse, json, readBody, type Ctx } from './http.ts';
import type { ZodTypeAny } from 'zod';

export type Auth = 'public' | 'user' | 'admin' | 'kill' | 'owner' | 'preview' | 'cron';
export interface App { cfg: Config; dispatcher: Dispatcher; gate: SafetyGate }
export interface Route {
  method: string;
  path: string;
  auth: Auth;
  live?: boolean;
  handler: (c: Ctx, app: App) => Promise<unknown>;
}

interface Compiled extends Route { re: RegExp; names: string[] }

function compile(r: Route): Compiled {
  const names: string[] = [];
  const re = new RegExp('^' + r.path.replace(/:([a-zA-Z]+)/g, (_, n: string) => { names.push(n); return '([^/]+)'; }) + '/?$');
  return { ...r, re, names };
}

let cronKeyCache: { key: string; at: number } | null = null;
function cronKey(cfg: Config): string {
  if (cronKeyCache && Date.now() - cronKeyCache.at < 30_000) return cronKeyCache.key;
  try { cronKeyCache = { key: readFileSync(cfg.cronKeyFile, 'utf8').trim(), at: Date.now() }; } catch { cronKeyCache = { key: '', at: Date.now() }; }
  return cronKeyCache.key;
}

function checkCron(req: Request, cfg: Config, ip: string | null): void {
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const key = cronKey(cfg);
  const a = Buffer.from(given), b = Buffer.from(key);
  const okKey = key.length > 0 && a.length === b.length && timingSafeEqual(a, b);
  const local = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
  if (!okKey || !local) throw new HttpError('unauthenticated', 'Invalid cron credentials.');
}

export function createHandler(app: App, routes: Route[]) {
  const table = routes.map(compile);
  type ServerWithUpgrade = Ctx['server'] & Pick<Server<LiveStream>, 'upgrade'>;
  function handle(req: Request, server: Ctx['server'] & { upgrade?: never }): Promise<Response>;
  function handle(req: Request, server: ServerWithUpgrade): Promise<Response | undefined>;
  async function handle(req: Request, server: Ctx['server'] | ServerWithUpgrade): Promise<Response | undefined> {
    const url = new URL(req.url);
    const cors = corsHeaders(app.cfg, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      if (!url.pathname.startsWith('/api')) throw new HttpError('not_found', 'Not found.');
      const path = url.pathname.slice(4) || '/';
      let matched: Compiled | null = null; let m: RegExpExecArray | null = null; let pathMatched = false;
      for (const r of table) {
        const x = r.re.exec(path);
        if (!x) continue;
        pathMatched = true;
        if (r.method === req.method) { matched = r; m = x; break; }
      }
      if (!matched || !m) throw new HttpError(pathMatched ? 'invalid' : 'not_found', pathMatched ? 'Method not allowed.' : 'Not found.');
      const upgrade = req.headers.get('upgrade');
      if (upgrade !== null && (upgrade.toLowerCase() !== 'websocket' || req.method !== 'GET' ||
          !matched.live || matched.auth !== 'user' || !livePort(app.cfg) || !cors['access-control-allow-origin'])) {
        throw forbidden('Live connection not allowed.');
      }
      const params: Record<string, string> = {};
      matched.names.forEach((n, i) => { params[n] = decodeURIComponent(m![i + 1]!); });

      const ctx = { req, url, params, cfg: app.cfg, server, setCookie: null } as unknown as Ctx;
      ctx.body = <S extends ZodTypeAny>(schema: S) => readBody(req, schema);
      if (matched.auth === 'cron') {
        checkCron(req, app.cfg, server.requestIP(req)?.address ?? null);
      } else {
        const session = await identity(req, app.cfg);
        if (!session && matched.auth !== 'public') throw new HttpError('unauthenticated', 'Please sign in.');
        if (session) {
          ctx.user = session.user;
          ctx.viewer = session.viewer;
          ctx.previewId = session.previewId;
          // Fail closed for every normal workspace route, including new GETs and upgrades.
          const sessionRoute = matched.path === '/session' && ['GET', 'DELETE'].includes(req.method);
          if (session.viewer && (matched.live || (matched.auth !== 'preview' && !sessionRoute))) {
            throw forbidden('Return to your account to use the workspace.');
          }
        }
        if (matched.auth === 'preview' && !ctx.viewer) throw forbidden('Start an Owner preview first.');
        const user = ctx.user;
        if (matched.auth === 'owner' && !user.canKillSwitch) throw forbidden('Owner only.');
        if (matched.auth === 'admin' && !user.canAdmin) throw forbidden('Admins only.');
        if (matched.auth === 'kill' && !user.canKillSwitch) {
          await audit(db(), { actorKind: 'user', actorUserId: user.id, action: 'kill_switch', outcome: 'denied', details: { reason: 'not the kill-switch holder' } }).catch(() => undefined);
          throw forbidden('Only the kill-switch holder can do this.');
        }
      }
      let out = await matched.handler(ctx, app);
      if (out instanceof LiveStream) out = new LiveStream(authenticatedStream(ctx, out.setup));
      if (upgrade) {
        if (!(out instanceof LiveStream) || !('upgrade' in server) || !server.upgrade(req, { data: out })) {
          throw new HttpError('invalid', 'Cannot upgrade live connection.');
        }
        return; // Bun owns the upgraded connection.
      }
      if (out instanceof LiveStream) {
        server.timeout(req, 0);
        out = sse(req, out.setup);
      }
      const preview = out && typeof out === 'object' && 'saved' in out && out.saved === false;
      if (!preview && req.method !== 'GET' && /^\/(access|user-agents|studio|connections|connected-accounts)(\/|$)/.test(path)) {
        // Personal client, group and skill changes are already in that person's session fingerprint.
        if (/^\/(studio|connections|connected-accounts)(\/|$)/.test(path)) {
          await db()`update app.owner_options set access_revision=access_revision+1 where singleton`;
        }
        await app.dispatcher.recheckAccess();
        await recheckBriefs();
      }
      const res = out instanceof Response ? out : json(out);
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      if (ctx.setCookie) res.headers.append('set-cookie', ctx.setCookie);
      if (ctx.viewer || ctx.setCookie || matched.path === '/session') res.headers.set('cache-control', 'private, no-store');
      return res;
    } catch (e) {
      const res = errorResponse(e);
      if (res.status === 401 && req.method === 'GET' && /^\/api\/session\/?$/.test(url.pathname) && readCookie(req, COOKIE)) {
        res.headers.append('set-cookie', clearCookie());
      }
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v);
      return res;
    }
  }
  return handle;
}
