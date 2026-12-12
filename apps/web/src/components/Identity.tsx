'use client';
import { useEffect, useState } from 'react';
import type { User, UserRole } from '@koup-agents/contracts';
import { api, errorMessage } from '@/lib/api';
import { ROLE_LABEL } from '@/lib/format';
import { KoupMark, Icon } from './icons';
import { Avatar, ErrorState, Notice, Skeleton, Spinner, plainName, cx } from './ui';
import { usePrefs, type ThemePref } from './Prefs';

export const ROLE_SUMMARY: Record<UserRole, string> = {
  system: 'Scheduled runs',
  owner: 'Every agent and all 50 clients. Approves any change and holds the kill switch.',
  ops_manager: 'Every agent and all 50 clients. Approves any change and edits settings.',
  account_manager: 'Most agents, clients 1–10. Approves changes up to the account-manager limit.',
  media_buyer: 'Meta, creative and analyst (ask only), clients 1–20.',
  creative_lead: 'Creative (assign) and Meta (ask only), all clients.',
  sales_lead: 'Sales and liaison (assign), analyst (ask only), clients 11–25.',
};

/** "Choose who you are": the first-visit screen. No passwords in this prototype. */
export function IdentityChooser({ onChosen }: { onChosen: () => void | Promise<void> }) {
  const [users, setUsers] = useState<User[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { theme, setTheme } = usePrefs();

  const load = () => { setError(null); setUsers(null); api.signInUsers().then((r) => setUsers(r.users)).catch(setError); };
  useEffect(load, []);

  const choose = async (u: User) => {
    setBusy(u.id); setFormError(null);
    try { await api.signIn(u.id); await onChosen(); } catch (e) { setFormError(errorMessage(e)); setBusy(null); }
  };
  const nextTheme: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };

  return (
    <main className="min-h-dvh bg-bg">
      <div className="mx-auto flex min-h-dvh w-full max-w-[560px] flex-col px-5 py-8">
        <header className="flex items-center gap-2">
          <KoupMark size={20} className="text-accent" />
          <span className="text-[15px] font-semibold tracking-[-0.01em]">Koup Agents</span>
          <button className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-fg"
            aria-label={`Theme: ${theme}. Switch to ${nextTheme[theme]}`} title={`Theme: ${theme}`} onClick={() => setTheme(nextTheme[theme])}>
            <Icon name={theme === 'dark' ? 'moon' : theme === 'light' ? 'sun' : 'monitor'} />
          </button>
        </header>

        <div className="flex flex-1 flex-col justify-center py-10">
          <h1 className="font-display text-[34px] leading-tight text-fg">Who’s working today?</h1>
          <p className="mt-2 text-[14px] leading-relaxed text-muted">Choose a local profile to open its personal agent, assigned clients and conversations.</p>

          {formError && <Notice tone="danger" className="mt-5">{formError}</Notice>}
          <div className="mt-7">
            {error != null && <ErrorState error={error} onRetry={load} compact />}
            {!users && !error && (
              <div className="flex flex-col" role="status" aria-label="Loading people">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="flex items-center gap-3 border-b border-line py-3.5"><Skeleton className="h-9 w-9 rounded-full" /><div className="flex-1"><Skeleton className="mb-1.5 h-3.5 w-32" /><Skeleton className="h-3 w-64" /></div></div>
                ))}
              </div>
            )}
            {users && users.length === 0 && <Notice>No active people were returned by the runtime. Run the seed first.</Notice>}
            {users && users.length > 0 && (
              <ul className="border-t border-line">
                {users.map((u) => (
                  <li key={u.id}>
                    <button onClick={() => void choose(u)} disabled={busy !== null}
                      className={cx('group flex w-full items-center gap-3.5 border-b border-line px-1 py-3.5 text-left transition-colors hover:bg-hover/60 disabled:opacity-60', busy === u.id && 'bg-hover/60')}>
                      <Avatar name={u.displayName} size={36} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="text-[14.5px] font-medium text-fg">{plainName(u.displayName)}</span>
                          <span className="text-[12.5px] text-muted">{ROLE_LABEL[u.role]}</span>
                        </span>
                        <span className="mt-0.5 block text-[13px] leading-snug text-muted">{u.canKillSwitch ? 'Owner · Full workspace control and read-only account previews' : u.canAdmin ? 'Admin · Team access and client assignments' : 'Personal agent and assigned specialists'}</span>
                      </span>
                      {busy === u.id ? <Spinner size={15} className="text-muted" /> : <Icon name="arrowRight" size={15} className="text-faint opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <p className="text-[12.5px] leading-relaxed text-faint">A prototype with no passwords. Every change an agent proposes is simulated; nothing is sent to Meta, GHL or WhatsApp.</p>
      </div>
    </main>
  );
}
