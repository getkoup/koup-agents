'use client';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';
import { IconButton, Portal, useOverlay } from '../ui';
import { Icon } from '../icons';
import { CardDetailView } from './CardDetailView';

/**
 * Cards open in a right-side drawer driven by `?card=<id>`, so Back closes it and the
 * URL can be shared. `/cards/:id` still renders the full page.
 */
let pushedFrom: string | null = null;

export function useOpenCard() {
  const router = useRouter();
  return useCallback((id: string) => {
    const u = new URL(window.location.href);
    const had = u.searchParams.has('card');
    if (!had) pushedFrom = u.pathname + u.search;
    u.searchParams.set('card', id);
    const href = u.pathname + u.search;
    if (had) router.replace(href, { scroll: false }); else router.push(href, { scroll: false });
  }, [router]);
}

export function CardDrawerHost() {
  const params = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const id = params.get('card');
  const open = !!id && !pathname.startsWith('/cards/');
  const close = useCallback(() => {
    const u = new URL(window.location.href);
    u.searchParams.delete('card');
    const base = u.pathname + u.search;
    if (pushedFrom === base) { pushedFrom = null; router.back(); } else router.replace(base, { scroll: false });
  }, [router]);
  const ref = useOverlay(open, close);
  if (!open || !id) return null;
  return (
    <Portal>
      <div className="fixed inset-0 z-[60]">
        <div className="fade-in absolute inset-0 bg-[var(--scrim)] md:bg-black/[0.06] md:dark:bg-black/20" onClick={close} aria-hidden="true" />
        <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Card details"
          className="slide-in absolute inset-0 flex flex-col bg-bg outline-none md:inset-y-2 md:left-auto md:right-2 md:w-[min(600px,calc(100vw-16px))] md:rounded-2xl md:border md:border-line md:shadow-pop">
          <header className="flex h-12 shrink-0 items-center gap-1 border-b border-line px-3">
            <IconButton label="Close card" onClick={close}><Icon name="x" size={17} /></IconButton>
            <span className="text-[13px] font-medium text-muted">Card</span>
            <Link href={`/cards/${id}`} className="ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted hover:bg-hover hover:text-fg">
              <Icon name="external" size={14} />Open as page
            </Link>
          </header>
          <div className="scroll-y flex-1 px-5 pb-10 pt-5 sm:px-6">
            <CardDetailView cardId={id} key={id} inDrawer />
          </div>
        </div>
      </div>
    </Portal>
  );
}
