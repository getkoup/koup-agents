'use client';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

export type ThemePref = 'system' | 'light' | 'dark';
interface Prefs {
  theme: ThemePref;
  setTheme: (t: ThemePref) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
}
const Ctx = createContext<Prefs | null>(null);
export function usePrefs(): Prefs {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePrefs outside PrefsProvider');
  return v;
}

/** Theme (localStorage `ka_theme`, follows the system by default) and sidebar state (`ka_sidebar`). */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemePref>('system');
  const [sidebarCollapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try {
      const t = localStorage.getItem('ka_theme');
      if (t === 'light' || t === 'dark' || t === 'system') setThemeState(t);
      setCollapsed(localStorage.getItem('ka_sidebar') === 'collapsed');
    } catch { /* storage unavailable */ }
  }, []);
  useEffect(() => {
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.classList.toggle('dark', dark);
      document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
  const setTheme = useCallback((t: ThemePref) => { try { localStorage.setItem('ka_theme', t); } catch { /* ignore */ } setThemeState(t); }, []);
  const setSidebarCollapsed = useCallback((v: boolean) => { try { localStorage.setItem('ka_sidebar', v ? 'collapsed' : 'open'); } catch { /* ignore */ } setCollapsed(v); }, []);
  return <Ctx.Provider value={{ theme, setTheme, sidebarCollapsed, setSidebarCollapsed }}>{children}</Ctx.Provider>;
}
