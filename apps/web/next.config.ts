import type { NextConfig } from 'next';

// /api/* is served by src/app/api/[...path]/route.ts: a streaming proxy to the
// runtime (KOUP_RUNTIME_URL) or, with KOUP_MOCK=1, an in-process mock.
const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  allowedDevOrigins: ['127.0.0.1', 'localhost'],
  typedRoutes: false,
  // Next 16 writes AGENTS.md files into the app by default; this repo does not want them.
  agentRules: false,
  experimental: { agentUpgrade: false },
};
export default config;
