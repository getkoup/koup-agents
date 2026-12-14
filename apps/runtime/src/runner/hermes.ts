import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../config.ts';
import type { HermesEvent, Runner, RunnerHandle, RunnerInput, RunnerResult, Tokens } from './types.ts';

/** Parse one JSONL line from `hermes chat --format stream-json`. Unknown or malformed lines return null. */
export function parseHermesLine(line: string): HermesEvent | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    const o = JSON.parse(t) as Record<string, unknown>;
    switch (o.type) {
      case 'system': return o.subtype === 'init' ? (o as unknown as HermesEvent) : null;
      case 'text': return typeof o.text === 'string' ? (o as unknown as HermesEvent) : null;
      case 'tool_use': case 'tool_result': case 'result': return o as unknown as HermesEvent;
      default: return null;
    }
  } catch { return null; }
}

export function normalizeTokens(t: Partial<Tokens> | undefined | null): Tokens | null {
  if (!t) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const input = n(t.input), output = n(t.output);
  return { input, output, total: n(t.total) || input + output, cache_read: n(t.cache_read), cache_write: n(t.cache_write) };
}

export const PREFILL_FILE = 'prefill.json';

/** Command-line arguments for one `hermes chat` run. */
export function hermesArgs(input: RunnerInput): string[] {
  const args = ['-p', input.profile, 'chat', '--query-file', '-', '--format', 'stream-json', '--source', 'tool', '-t', 'koup',
    '--max-turns', String(input.maxTurns), '-m', input.model];
  if (input.reasoning) args.push('--reasoning', input.reasoning);
  if (input.runBudgetSeconds && input.runBudgetSeconds > 0) args.push('--run-budget', String(Math.floor(input.runBudgetSeconds)));
  if (input.resumeSessionId) args.push('--resume', input.resumeSessionId);
  return args;
}

/**
 * The process env for one run (build plan 3.7): exactly {PATH, HOME, LANG, KOUP_RUN_TOKEN}, plus
 * HERMES_EPHEMERAL_SYSTEM_PROMPT when a system prompt is set and HERMES_PREFILL_MESSAGES_FILE when prefill messages
 * were written to `prefillPath`.
 */
export function hermesEnv(input: RunnerInput, prefillPath: string | null): Record<string, string> {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? '', LANG: process.env.LANG ?? 'C.UTF-8', KOUP_RUN_TOKEN: input.token };
  if (input.systemPrompt) env.HERMES_EPHEMERAL_SYSTEM_PROMPT = input.systemPrompt;
  if (prefillPath) env.HERMES_PREFILL_MESSAGES_FILE = prefillPath;
  return env;
}

/** Writes prefill.json (0600) into the run dir when there are messages; returns its absolute path or null. */
export async function writePrefill(cwd: string, messages: RunnerInput['prefillMessages']): Promise<string | null> {
  if (!messages?.length) return null;
  const path = join(cwd, PREFILL_FILE);
  await writeFile(path, JSON.stringify(messages), { mode: 0o600 });
  return path;
}

type Spawn = (cmd: string[], opts: { cwd: string; env: Record<string, string>; stdin: 'pipe'; stdout: 'pipe'; stderr: 'pipe' }) => import('bun').Subprocess<'pipe', 'pipe', 'pipe'>;

/** Hermes CLI runner (SPEC 2 fact 2 and 8.2, build plan 3.7). Env: see hermesEnv; cwd is an empty temp dir, deleted after the run. */
export class HermesRunner implements Runner {
  /** `spawn` is replaceable so tests can check the command, env and prefill file without running Hermes. */
  constructor(private cfg: Config, private spawn: Spawn = (cmd, opts) => Bun.spawn(cmd, opts) as import('bun').Subprocess<'pipe', 'pipe', 'pipe'>) {}

  start(input: RunnerInput, onEvent: (e: HermesEvent) => void): RunnerHandle {
    const started = Date.now();
    const cwd = join(this.cfg.runDir, input.runId);
    let proc: import('bun').Subprocess<'pipe', 'pipe', 'pipe'> | null = null;
    let cancelReason: 'user' | 'kill_switch' | 'lease_lost' | null = null;
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const terminate = () => {
      if (!proc || proc.killed) return;
      proc.kill('SIGTERM');
      killTimer = setTimeout(() => { try { proc?.kill('SIGKILL'); } catch { /* already gone */ } }, 5_000);
    };

    const result = (async (): Promise<RunnerResult> => {
      await mkdir(cwd, { recursive: true });
      const args = hermesArgs(input);

      let text = '';
      let final: Extract<HermesEvent, { type: 'result' }> | null = null;
      let sessionId: string | null = null;
      let stderrTail = '';
      try {
        const env = hermesEnv(input, await writePrefill(cwd, input.prefillMessages));
        proc = this.spawn([this.cfg.hermesBin, ...args], { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
        if (cancelReason) terminate();
        const timer = setTimeout(() => { timedOut = true; terminate(); }, input.timeoutMs);
        proc.stdin.write(input.prompt);
        await proc.stdin.end();

        const readErr = (async () => {
          const dec = new TextDecoder();
          for await (const chunk of proc!.stderr as ReadableStream<Uint8Array>) stderrTail = (stderrTail + dec.decode(chunk)).slice(-1500);
        })();
        const dec = new TextDecoder();
        let buf = '';
        const handle = (line: string) => {
          const ev = parseHermesLine(line);
          if (!ev) return;
          if (ev.type === 'system' && ev.session_id) sessionId = ev.session_id;
          if (ev.type === 'text') text += ev.text;
          if (ev.type === 'result') { final = ev; if (ev.session_id) sessionId = ev.session_id; }
          onEvent(ev);
        };
        for await (const chunk of proc.stdout as ReadableStream<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n')) >= 0) { handle(buf.slice(0, i)); buf = buf.slice(i + 1); }
        }
        if (buf.trim()) handle(buf);
        const code = await proc.exited;
        clearTimeout(timer);
        await readErr.catch(() => undefined);
        if (killTimer) clearTimeout(killTimer);

        const f = final as Extract<HermesEvent, { type: 'result' }> | null;
        const exitCode = f?.exit_code ?? code;
        let status: RunnerResult['status'] = exitCode === 0 ? 'succeeded' : exitCode === 130 ? 'cancelled' : 'failed';
        if (timedOut) status = 'timed_out';
        else if (cancelReason) status = 'cancelled';
        const err = status === 'succeeded' ? null
          : timedOut ? 'timed out' : cancelReason ? `cancelled (${cancelReason})` : (f?.error ?? (stderrTail.trim().split('\n').slice(-2).join(' | ') || `hermes exited with ${exitCode}`));
        return { status, exitCode, text: f?.text ?? text, tokens: normalizeTokens(f?.tokens), durationMs: f?.duration_ms ?? Date.now() - started, sessionId, error: err };
      } catch (e) {
        return { status: 'failed', exitCode: null, text, tokens: null, durationMs: Date.now() - started, sessionId, error: `runner error: ${(e as Error).message}` };
      } finally {
        await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
      }
    })();

    return {
      get pid() { return proc?.pid ?? null; },
      cancel(reason) { if (!cancelReason) cancelReason = reason; terminate(); },
      result,
    };
  }
}
