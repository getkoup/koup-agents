'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StreamEvent } from '@koup-agents/contracts';

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export interface Async<T> { data: T | null; error: unknown; loading: boolean; reload: () => Promise<void>; set: (u: (prev: T | null) => T | null) => void }

/** Loads on mount and when `key` changes. `reload` refetches silently (keeps data while loading). */
export function useAsync<T>(fn: () => Promise<T>, key: string): Async<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({ data: null, error: null, loading: true });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);
  const run = useCallback(async (silent: boolean) => {
    const my = ++seq.current;
    if (!silent) setState({ data: null, error: null, loading: true });
    try {
      const data = await fnRef.current();
      if (my === seq.current) setState({ data, error: null, loading: false });
    } catch (error) {
      if (my === seq.current) setState((s) => ({ data: silent ? s.data : null, error, loading: false }));
    }
  }, []);
  useEffect(() => { void run(false); return () => { seq.current++; }; }, [key, run]);
  const set = useCallback((u: (prev: T | null) => T | null) => setState((s) => ({ ...s, data: u(s.data) })), []);
  return { ...state, reload: () => run(true), set };
}

/* Board events: the shell holds one /board/stream connection; pages subscribe. */
// The board feed has no replay cursor. Refresh snapshots after a hidden tab returns.
type BoardEvent = StreamEvent | { type: 'board.resumed' };
type Listener = (ev: BoardEvent) => void;
const listeners = new Set<Listener>();
export function publishBoardEvent(ev: BoardEvent) { for (const l of [...listeners]) l(ev); }
export function useBoardEvents(handler: Listener) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const l: Listener = (e) => ref.current(e);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
}

export type ThemePref = 'system' | 'light' | 'dark';
export function useTheme(): [ThemePref, (t: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>('system');
  useEffect(() => {
    const stored = (localStorage.getItem('ka_theme') as ThemePref | null) ?? 'system';
    setPref(stored);
  }, []);
  useEffect(() => {
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.classList.toggle('dark', dark);
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [pref]);
  const set = useCallback((t: ThemePref) => { localStorage.setItem('ka_theme', t); setPref(t); }, []);
  return [pref, set];
}
