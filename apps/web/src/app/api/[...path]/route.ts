import type { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MOCK = process.env.KOUP_MOCK === '1';
const RUNTIME = (process.env.KOUP_RUNTIME_URL ?? 'http://127.0.0.1:4410').replace(/\/$/, '');

/** Headers that must not be copied between hops. */
const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-length', 'content-encoding', 'host', 'upgrade', 'te', 'trailer']);

async function proxy(req: NextRequest, path: string[]): Promise<Response> {
  const url = `${RUNTIME}/api/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  for (const name of ['cookie', 'content-type', 'accept', 'last-event-id', 'authorization']) {
    const v = req.headers.get(name);
    if (v) headers.set(name, v);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  let upstream: Response;
  try {
    upstream = await fetch(url, { method: req.method, headers, body: hasBody ? await req.arrayBuffer() : undefined, signal: req.signal, redirect: 'manual', cache: 'no-store' });
  } catch {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    return Response.json({ error: { code: 'internal', message: 'Cannot reach the runtime on 127.0.0.1:4410. Is it running?' } }, { status: 502 });
  }
  const out = new Headers();
  upstream.headers.forEach((v, k) => { if (!HOP.has(k.toLowerCase()) && k.toLowerCase() !== 'set-cookie') out.set(k, v); });
  for (const c of upstream.headers.getSetCookie()) out.append('set-cookie', c);
  if ((upstream.headers.get('content-type') ?? '').includes('text/event-stream')) {
    out.set('cache-control', 'no-cache, no-transform');
    out.set('x-accel-buffering', 'no');
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path } = await ctx.params;
  if (MOCK) {
    const { handleMock } = await import('@/mock/handler');
    return handleMock(req, path);
  }
  return proxy(req, path);
}

export { handle as GET, handle as POST, handle as PATCH, handle as PUT, handle as DELETE };
