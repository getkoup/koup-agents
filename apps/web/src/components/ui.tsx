'use client';
import {
  createContext, forwardRef, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type ComponentProps, type InputHTMLAttributes, type ReactNode, type RefObject, type SelectHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { ApiRequestError, errorMessage } from '@/lib/api';
import { Icon } from './icons';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
export const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const modKey = () => (isMac() ? '⌘' : 'Ctrl');

/* ------------------------------------------------------------------ Buttons */
type BtnVariant = 'primary' | 'accent' | 'secondary' | 'ghost' | 'danger' | 'quiet';
const BTN: Record<BtnVariant, string> = {
  primary: 'bg-ink text-ink-fg hover:opacity-90',
  accent: 'bg-accent text-accent-fg hover:bg-accent-hover',
  secondary: 'bg-surface text-fg border border-line-strong hover:bg-hover',
  ghost: 'text-muted hover:bg-hover hover:text-fg',
  quiet: 'text-fg hover:bg-hover',
  danger: 'bg-danger text-white hover:opacity-90 dark:text-[#1f1e1c]',
};
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md' | 'lg'; busy?: boolean }>(
  function Button({ variant = 'secondary', size = 'md', busy, className, children, disabled, ...rest }, ref) {
    const sizes = size === 'sm' ? 'h-7 px-2.5 text-[13px] gap-1.5 rounded-lg' : size === 'lg' ? 'h-10 px-4 text-[14px] gap-2 rounded-xl' : 'h-8 px-3 text-[13.5px] gap-1.5 rounded-lg';
    return (
      <button ref={ref} type="button" disabled={disabled || busy} aria-busy={busy || undefined}
        className={cx('inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-[background-color,opacity,color] duration-100 disabled:pointer-events-none disabled:opacity-45', sizes, BTN[variant], className)} {...rest}>
        {busy && <Spinner size={13} />}{children}
      </button>
    );
  });

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; size?: 'sm' | 'md'; tip?: boolean }>(
  function IconButton({ label, className, children, size = 'md', ...rest }, ref) {
    return (
      <button ref={ref} type="button" aria-label={label} title={label}
        className={cx('inline-flex shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg disabled:opacity-40', size === 'sm' ? 'h-7 w-7' : 'h-8 w-8', className)} {...rest}>
        {children}
      </button>
    );
  });

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg className={cx('spin shrink-0', className)} width={size} height={size} viewBox="0 0 24 24" fill="none" role="img" aria-label="Loading">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".2" strokeWidth="2.5" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ Inputs */
const field = 'w-full rounded-lg border border-line-strong bg-surface px-3 text-[13.5px] text-fg placeholder:text-faint transition-colors hover:border-faint focus:border-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/20 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-line-strong aria-[invalid=true]:border-danger';
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cx(field, 'h-9', className)} {...rest} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, ComponentProps<'textarea'>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cx(field, 'py-2 leading-relaxed', className)} {...rest} />;
});
export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={cx('relative inline-flex', className?.includes('w-') ? '' : 'w-full')}>
      <select className={cx(field, 'h-9 appearance-none pr-8', className)} {...rest}>{children}</select>
      <Icon name="chevronDown" size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" />
    </span>
  );
}
export function Field({ label, hint, children, className, error }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-[13px] font-medium text-fg">{label}</label>
      {children(id)}
      {error ? <p className="text-[12.5px] text-danger">{error}</p> : hint ? <p className="text-[12.5px] leading-snug text-muted">{hint}</p> : null}
    </div>
  );
}
export function Checkbox({ checked, onChange, label, disabled, description }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean; description?: ReactNode }) {
  return (
    <label className={cx('flex items-start gap-2.5 text-[13.5px]', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
      <input type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden="true" className={cx('mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-accent/40', checked ? 'border-ink bg-ink text-ink-fg' : 'border-line-strong bg-surface')}>
        {checked && <Icon name="check" size={11} strokeWidth={2.4} />}
      </span>
      <span className="min-w-0"><span className="block">{label}</span>{description && <span className="block text-[12.5px] text-muted">{description}</span>}</span>
    </label>
  );
}

/* ------------------------------------------------------------------ Labels */
export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'danger' | 'lock';
export const TONE_TEXT: Record<Tone, string> = { neutral: 'text-muted', accent: 'text-accent', ok: 'text-ok', warn: 'text-warn', danger: 'text-danger', lock: 'text-lock' };
const TONE_BG: Record<Tone, string> = {
  neutral: 'bg-sunken text-muted', accent: 'bg-accent-soft text-accent', ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn', danger: 'bg-danger-soft text-danger', lock: 'bg-lock-soft text-lock',
};
/** Small rounded label. Use sparingly; prefer plain muted text. */
export function Tag({ tone = 'neutral', children, className, title }: { tone?: Tone; children: ReactNode; className?: string; title?: string }) {
  return <span title={title} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-[1px] text-[11.5px] font-medium leading-[1.5]', TONE_BG[tone], className)}>{children}</span>;
}
export const Badge = Tag;
export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span aria-hidden="true" className={cx('inline-block h-[7px] w-[7px] shrink-0 rounded-full bg-current', TONE_TEXT[tone], pulse && 'pulse', className)} />;
}
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-strong bg-surface px-1 font-sans text-[11px] font-medium text-muted">{children}</kbd>;
}
export function Avatar({ name, size = 28, className }: { name: string; size?: number; className?: string }) {
  // One letter from the first word; text in parentheses is ignored ("Asha (Account Manager)" -> "A").
  const initial = (name.replace(/\([^)]*\)/g, ' ').trim().split(/\s+/)[0] ?? '?').slice(0, 1).toUpperCase() || '?';
  return (
    <span aria-hidden="true" className={cx('inline-flex shrink-0 select-none items-center justify-center rounded-full bg-active font-medium text-fg', className)}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>{initial}</span>
  );
}
/** "Maya (Owner)" -> "Maya" */
export const firstName = (displayName: string) => displayName.replace(/\([^)]*\)/g, '').trim().split(/\s+/)[0] ?? displayName;
export const plainName = (displayName: string) => displayName.replace(/\s*\([^)]*\)\s*/g, ' ').trim();

/* ------------------------------------------------------------------ Layout bits */
export function PageTitle({ children, sub, actions, className }: { children: ReactNode; sub?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cx('flex flex-wrap items-end justify-between gap-x-4 gap-y-3', className)}>
      <div className="min-w-0">
        <h1 className="font-display text-[28px] font-normal leading-tight text-fg">{children}</h1>
        {sub && <p className="mt-1 text-[13.5px] text-muted">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
export function SectionLabel({ children, className, right }: { children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <div className={cx('flex items-center justify-between gap-2', className)}>
      <h3 className="text-[12px] font-medium uppercase tracking-[0.06em] text-faint">{children}</h3>{right}
    </div>
  );
}
export function Section({ title, description, children, className, actions }: { title?: ReactNode; description?: ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  return (
    <section className={cx('py-6 first:pt-0', className)}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title && <h2 className="text-[15px] font-semibold text-fg">{title}</h2>}
            {description && <p className="mt-0.5 max-w-[60ch] text-[13px] leading-relaxed text-muted">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}
/** Hairline-separated label/value list. */
export function Facts({ rows, className }: { rows: [ReactNode, ReactNode][]; className?: string }) {
  return (
    <dl className={cx('grid grid-cols-[minmax(96px,132px)_1fr] gap-x-4 text-[13.5px]', className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="border-b border-line py-2 text-muted">{k}</dt>
          <dd className="min-w-0 break-words border-b border-line py-2 text-fg">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ------------------------------------------------------------------ States */
export function Skeleton({ className }: { className?: string }) { return <div aria-hidden="true" className={cx('skeleton', className)} />; }
export function LoadingBlock({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cx('flex flex-col gap-3', className)} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} className={cx('h-4', i % 3 === 0 ? 'w-2/3' : i % 3 === 1 ? 'w-full' : 'w-5/6')} />)}
    </div>
  );
}
export function EmptyState({ icon = 'chat', title, children, action, className }: { icon?: string; title: string; children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx('mx-auto flex max-w-[340px] flex-col items-center px-4 py-14 text-center', className)}>
      <Icon name={icon} size={22} className="mb-3 text-faint" />
      <h3 className="text-[14px] font-medium text-fg">{title}</h3>
      {children && <p className="mt-1 text-[13px] leading-relaxed text-muted">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
/** Error and refused states. A 403 is a calm "not available to you", not an error. */
export function ErrorState({ error, onRetry, compact, className }: { error: unknown; onRetry?: () => void; compact?: boolean; className?: string }) {
  const refused = error instanceof ApiRequestError && error.status === 403;
  const offline = error instanceof ApiRequestError && error.code === 'network';
  const title = refused ? 'Not available to you' : offline ? 'Cannot reach the runtime' : 'Something went wrong';
  return (
    <div role={refused ? 'status' : 'alert'} className={cx('mx-auto flex max-w-[380px] flex-col items-center px-4 text-center', compact ? 'py-8' : 'py-16', className)}>
      <Icon name={refused ? 'lock' : 'alert'} size={22} className={cx('mb-3', refused ? 'text-lock' : 'text-danger')} />
      <h3 className="text-[14px] font-medium">{title}</h3>
      <p className="mt-1 text-[13px] leading-relaxed text-muted">{errorMessage(error)}</p>
      {!refused && onRetry && <Button size="sm" className="mt-4" onClick={onRetry}><Icon name="refresh" size={13} />Try again</Button>}
    </div>
  );
}
/** Calm inline callout. */
export function Notice({ tone = 'neutral', icon, title, children, className, action }: { tone?: Tone; icon?: string; title?: ReactNode; children?: ReactNode; className?: string; action?: ReactNode }) {
  const ic = icon ?? (tone === 'danger' ? 'alert' : tone === 'lock' ? 'lock' : tone === 'ok' ? 'checkCircle' : tone === 'warn' ? 'clock' : 'info');
  const surface = tone === 'neutral' || tone === 'lock' ? 'border-line bg-sunken/60' : tone === 'accent' ? 'border-accent-line bg-accent-soft/60' : tone === 'ok' ? 'border-transparent bg-ok-soft' : tone === 'warn' ? 'border-transparent bg-warn-soft' : 'border-transparent bg-danger-soft';
  return (
    <div role={tone === 'danger' ? 'alert' : undefined} className={cx('flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[13px] leading-relaxed', surface, className)}>
      <Icon name={ic} size={15} className={cx('mt-[2px] shrink-0', TONE_TEXT[tone])} />
      <div className="min-w-0 flex-1">
        {title && <p className={cx('font-medium', tone === 'danger' ? 'text-danger' : 'text-fg')}>{title}</p>}
        {children && <div className={cx(title ? 'text-muted' : tone === 'danger' ? 'text-danger' : 'text-fg')}>{children}</div>}
      </div>
      {action}
    </div>
  );
}
export const InlineError = ({ children }: { children: ReactNode }) => <Notice tone="danger">{children}</Notice>;
export const InlineNote = ({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) => <Notice tone={tone}>{children}</Notice>;

/* ------------------------------------------------------------------ Segmented / Switch */
export function Segmented<T extends string>({ options, value, onChange, label, size = 'md', className }: { options: { id: T; label: ReactNode; icon?: string; count?: number }[]; value: T; onChange: (v: T) => void; label: string; size?: 'sm' | 'md'; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('inline-flex rounded-lg bg-sunken p-0.5', className)}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        const i = options.findIndex((o) => o.id === value);
        const n = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length];
        onChange(n.id); e.preventDefault();
        (e.currentTarget.querySelector(`[data-id="${n.id}"]`) as HTMLElement | null)?.focus();
      }}>
      {options.map((o) => (
        <button key={o.id} type="button" role="radio" aria-checked={value === o.id} data-id={o.id} tabIndex={value === o.id ? 0 : -1} onClick={() => onChange(o.id)}
          className={cx('inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors', size === 'sm' ? 'h-6 px-2 text-[12px]' : 'h-7 px-3 text-[13px]',
            value === o.id ? 'bg-surface text-fg shadow-[0_1px_2px_rgba(0,0,0,0.08)] dark:bg-active' : 'text-muted hover:text-fg')}>
          {o.icon && <Icon name={o.icon} size={13} />}{o.label}{o.count !== undefined && <span className="tabular text-faint">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cx('relative inline-flex h-[20px] w-[34px] shrink-0 items-center rounded-full transition-colors disabled:opacity-45', checked ? 'bg-ink' : 'bg-line-strong')}>
      <span className={cx('inline-block h-4 w-4 rounded-full bg-surface shadow-sm transition-transform dark:bg-bg', checked ? 'translate-x-[16px]' : 'translate-x-[2px]')} />
    </button>
  );
}

/* ------------------------------------------------------------------ Popover and menu */
/** Click-outside and Escape for a small floating panel. Returns focus to the trigger on Escape. */
export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node) && !triggerRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); triggerRef.current?.focus(); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey, true); };
  }, [open]);
  return { open, setOpen, ref, triggerRef, toggle: () => setOpen((o) => !o), close: () => setOpen(false) };
}
/** Decides whether a popover anchored to `anchor` should open upward. */
export function usePlacement(anchor: RefObject<HTMLElement | null>, open: boolean, needed = 320): 'up' | 'down' {
  return usePlacementSpace(anchor, open, needed).place;
}
/** Which side of the anchor has room, and how many pixels are free there (for max-height). */
export function usePlacementSpace(anchor: RefObject<HTMLElement | null>, open: boolean, needed = 320): { place: 'up' | 'down'; space: number } {
  const [p, setP] = useState<{ place: 'up' | 'down'; space: number }>({ place: 'down', space: 480 });
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom, above = r.top;
    const place = below < needed && above > below ? 'up' : 'down';
    setP({ place, space: Math.max(160, (place === 'up' ? above : below) - 16) });
  }, [open, anchor, needed]);
  return p;
}
export function MenuPanel({ children, className, label, panelRef, style }: { children: ReactNode; className?: string; label: string; panelRef?: RefObject<HTMLDivElement | null>; style?: React.CSSProperties }) {
  // Arrow-key navigation across [role=menuitem*] / [role=option] children.
  return (
    <div ref={panelRef} role="menu" aria-label={label} style={style}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
        const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"]),[role="option"]:not([aria-disabled="true"])')];
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(document.activeElement as HTMLElement);
        const n = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
        items[n].focus();
      }}
      className={cx('fade-up z-50 rounded-xl border border-line bg-surface p-1 shadow-pop', className)}>
      {children}
    </div>
  );
}
export function MenuItem({ icon, children, onClick, hint, danger, checked, role = 'menuitem', disabled, right, autoFocus }: { icon?: string; children: ReactNode; onClick?: () => void; hint?: ReactNode; danger?: boolean; checked?: boolean; role?: 'menuitem' | 'menuitemradio' | 'option'; disabled?: boolean; right?: ReactNode; autoFocus?: boolean }) {
  return (
    <button type="button" role={role} aria-checked={role === 'menuitemradio' ? !!checked : undefined} aria-selected={role === 'option' ? !!checked : undefined} aria-disabled={disabled || undefined}
      autoFocus={autoFocus} onClick={disabled ? undefined : onClick}
      className={cx('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[13.5px] outline-none transition-colors focus-visible:bg-hover', disabled ? 'cursor-not-allowed text-faint' : danger ? 'text-danger hover:bg-danger-soft' : 'text-fg hover:bg-hover')}>
      {icon && <Icon name={icon} size={15} className={cx('shrink-0', danger ? '' : 'text-muted')} />}
      <span className="min-w-0 flex-1">{children}{hint && <span className="block text-[12px] leading-snug text-muted">{hint}</span>}</span>
      {right}
      {checked && role !== 'option' && <Icon name="check" size={14} className="shrink-0 text-fg" />}
    </button>
  );
}
export const MenuSeparator = () => <div role="separator" className="mx-1 my-1 h-px bg-line" />;
export const MenuLabel = ({ children }: { children: ReactNode }) => <div className="px-2.5 pb-1 pt-2 text-[11.5px] font-medium text-faint">{children}</div>;

/* ------------------------------------------------------------------ Overlays */
function focusables(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && (el.offsetParent !== null || el === document.activeElement));
}
/** Focus trap, Escape and focus restore for modal surfaces. */
export function useOverlay(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      // A record dialog can be opened from an already-expanded answer table.
      const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]');
      const top = dialogs[dialogs.length - 1];
      if (top && ref.current && !top.contains(ref.current)) return;
      if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); closeRef.current(); return; }
      if (e.key === 'Tab' && ref.current) {
        const f = focusables(ref.current);
        if (!f.length) { e.preventDefault(); ref.current.focus(); return; }
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    const t = setTimeout(() => { (ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current)?.focus(); }, 0);
    return () => { document.removeEventListener('keydown', onKey); clearTimeout(t); if (prev && document.contains(prev)) prev.focus?.(); };
  }, [open]);
  return ref;
}
export function Portal({ children }: { children: ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? createPortal(children, document.body) : null;
}
export function Modal({ open, onClose, title, description, children, footer, wide, tone }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; children?: ReactNode; footer?: ReactNode; wide?: boolean; tone?: 'danger' }) {
  const ref = useOverlay(open, onClose);
  if (!open) return null;
  return (
    <Portal>
      <div className="fade-in fixed inset-0 z-[80] flex items-end justify-center bg-[var(--scrim)] sm:items-center sm:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}
          className={cx('sheet-up flex max-h-[92dvh] w-full flex-col rounded-t-2xl border border-line bg-surface shadow-pop outline-none sm:rounded-2xl', wide ? 'sm:max-w-[620px]' : 'sm:max-w-[440px]')}>
          <header className="flex items-start gap-3 px-5 pb-2 pt-5">
            <div className="min-w-0 flex-1">
              <h2 className={cx('font-display text-[21px] leading-snug', tone === 'danger' && 'text-danger')}>{title}</h2>
              {description && <div className="mt-1.5 text-[13.5px] leading-relaxed text-muted">{description}</div>}
            </div>
            <IconButton label="Close" size="sm" onClick={onClose} className="-mr-1.5 -mt-0.5"><Icon name="x" /></IconButton>
          </header>
          {children && <div className="scroll-y flex-1 px-5 py-3">{children}</div>}
          {footer && <footer className="flex flex-wrap justify-end gap-2 px-5 pb-5 pt-3">{footer}</footer>}
        </div>
      </div>
    </Portal>
  );
}

/* ------------------------------------------------------------------ Toasts */
type ToastTone = 'ok' | 'danger' | 'neutral';
type ToastItem = { id: number; tone: ToastTone; text: string; action?: { label: string; run: () => void } };
type ToastFn = (tone: ToastTone, text: string, action?: ToastItem['action']) => void;
const ToastCtx = createContext<ToastFn>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const dismiss = useCallback((id: number) => setItems((s) => s.filter((i) => i.id !== id)), []);
  const push = useCallback<ToastFn>((tone, text, action) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s.slice(-2), { id, tone, text, action }]);
    setTimeout(() => dismiss(id), tone === 'danger' ? 7000 : 4000);
  }, [dismiss]);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-5 z-[90] flex flex-col items-center gap-2 px-4" aria-live="polite" aria-atomic="false">
        {items.map((t) => (
          <div key={t.id} role="status" className="fade-up pointer-events-auto flex max-w-[460px] items-center gap-2.5 rounded-xl bg-ink py-2 pl-3.5 pr-2 text-[13px] text-ink-fg shadow-pop">
            <Icon name={t.tone === 'danger' ? 'alert' : t.tone === 'ok' ? 'checkCircle' : 'info'} size={15} className={cx('shrink-0', t.tone === 'danger' ? 'text-[#f0a597] dark:text-danger' : 'opacity-70')} />
            <span className="min-w-0 flex-1">{t.text}</span>
            {t.action && <button className="rounded-md px-2 py-0.5 font-medium underline-offset-2 hover:underline" onClick={() => { t.action?.run(); dismiss(t.id); }}>{t.action.label}</button>}
            <button aria-label="Dismiss" className="rounded-md p-1 opacity-60 hover:opacity-100" onClick={() => dismiss(t.id)}><Icon name="x" size={13} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ------------------------------------------------------------------ Disclosure */
export function Disclosure({ label, children, defaultOpen = false, className, meta }: { label: ReactNode; children: ReactNode; defaultOpen?: boolean; className?: string; meta?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  return (
    <div className={className}>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)} className="group inline-flex items-center gap-1.5 rounded-md py-0.5 text-[13px] text-muted hover:text-fg">
        <Icon name="chevron" size={12} className={cx('transition-transform duration-150', open && 'rotate-90')} />{label}{meta && <span className="text-faint">{meta}</span>}
      </button>
      {open && <div id={id} className="fade-in mt-2">{children}</div>}
    </div>
  );
}
export function CodeBlock({ value, className, maxH = 'max-h-72' }: { value: unknown; className?: string; maxH?: string }) {
  return <pre className={cx('overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line bg-sunken px-3.5 py-3 font-mono text-[12px] leading-relaxed text-muted', maxH, className)}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>;
}

/* ------------------------------------------------------------------ Local storage state */
export function useLocalState<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try { const s = localStorage.getItem(key); if (s !== null) setV(JSON.parse(s) as T); } catch { /* ignore */ }
  }, [key]);
  const set = useCallback((n: T | ((p: T) => T)) => {
    setV((p) => {
      const val = typeof n === 'function' ? (n as (p: T) => T)(p) : n;
      try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* ignore */ }
      return val;
    });
  }, [key]);
  return [v, set];
}

/** True when the viewport is narrower than `px`. */
export function useNarrow(px = 768) {
  const [n, setN] = useState(false);
  useEffect(() => {
    const mq = matchMedia(`(max-width: ${px - 1}px)`);
    const f = () => setN(mq.matches);
    f(); mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, [px]);
  return n;
}

/* ------------------------------------------------------------------ Filter pill */
/** A quiet toolbar filter: a pill that opens a searchable single-choice list. */
export function FilterPill<T extends string>({ label, value, options, onChange, allLabel, searchable }: { label: string; value: T | ''; options: { id: T; label: string; hint?: string }[]; onChange: (v: T | '') => void; allLabel: string; searchable?: boolean }) {
  const pop = usePopover<HTMLDivElement>();
  const [q, setQ] = useState('');
  useEffect(() => { if (!pop.open) setQ(''); }, [pop.open]);
  const current = options.find((o) => o.id === value);
  const s = q.trim().toLowerCase();
  const list = s ? options.filter((o) => o.label.toLowerCase().includes(s)) : options;
  const pick = (v: T | '') => { onChange(v); pop.close(); pop.triggerRef.current?.focus(); };
  return (
    <div className="relative">
      <button ref={pop.triggerRef} type="button" aria-haspopup="listbox" aria-expanded={pop.open} onClick={pop.toggle} aria-label={`${label}: ${current?.label ?? allLabel}`}
        className={cx('inline-flex h-8 max-w-[240px] items-center gap-1.5 rounded-lg border px-2.5 text-[13px] transition-colors', current ? 'border-line-strong bg-surface text-fg' : 'border-transparent text-muted hover:bg-hover hover:text-fg', pop.open && 'bg-hover')}>
        <span className="shrink-0 text-faint">{label}</span>
        <span className="truncate">{current?.label ?? 'All'}</span>
        <Icon name="chevronDown" size={12} className="shrink-0 text-faint" />
      </button>
      {pop.open && (
        <MenuPanel panelRef={pop.ref} label={label} className="absolute left-0 top-[calc(100%+4px)] flex max-h-[min(400px,60dvh)] w-[280px] flex-col">
          {(searchable ?? options.length > 8) && (
            <div className="flex items-center gap-2 border-b border-line px-2.5 pb-1.5 pt-1">
              <Icon name="search" size={14} className="text-faint" />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find ${label.toLowerCase()}`} aria-label={`Find ${label.toLowerCase()}`}
                onKeyDown={(e) => { if (e.key === 'Enter' && list[0]) pick(list[0].id); }}
                className="h-7 w-full bg-transparent text-[13.5px] outline-none placeholder:text-faint" />
            </div>
          )}
          <div role="listbox" aria-label={label} className="min-h-0 flex-1 overflow-y-auto pt-1">
            {!s && <MenuItem role="option" checked={!value} onClick={() => pick('')} autoFocus={!(searchable ?? options.length > 8)} right={!value ? <Icon name="check" size={14} /> : undefined}>{allLabel}</MenuItem>}
            {list.map((o) => <MenuItem key={o.id} role="option" checked={o.id === value} onClick={() => pick(o.id)} hint={o.hint} right={o.id === value ? <Icon name="check" size={14} /> : undefined}>{o.label}</MenuItem>)}
            {list.length === 0 && <p className="px-2.5 py-3 text-[13px] text-muted">Nothing matches.</p>}
          </div>
        </MenuPanel>
      )}
    </div>
  );
}
