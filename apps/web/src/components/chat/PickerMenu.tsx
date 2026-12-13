'use client';
import { useLayoutEffect, type ReactNode } from 'react';
import { MenuPanel, type usePopover } from '../ui';

type Picker = 'agent' | 'client';
type Viewport = Pick<VisualViewport, 'width' | 'height' | 'offsetTop' | 'offsetLeft'>;

// Fixed to the visible part of the page, including when the keyboard pans it.
// On very short screens let the menu cover the trigger to keep options usable.
export function pickerPosition(kind: Picker, trigger: Pick<DOMRect, 'left' | 'top' | 'bottom'>, view: Viewport) {
  const edge = 12;
  const top = view.offsetTop + edge, bottom = view.offsetTop + view.height - edge;
  const width = Math.min(kind === 'agent' ? 360 : 320, Math.max(0, view.width - 2 * edge));
  const left = Math.max(view.offsetLeft + edge, Math.min(trigger.left, view.offsetLeft + view.width - edge - width));
  const above = Math.min(bottom, trigger.top - 6) - top;
  const below = bottom - Math.max(top, trigger.bottom + 6);
  const cap = kind === 'agent' ? 460 : 420;
  if (Math.max(above, below) < 160) {
    return { left, width, top, maxHeight: Math.max(0, bottom - top), up: false };
  }
  const up = below < cap && above > below;
  return { left, width, top: up ? top + above : bottom - below, maxHeight: Math.min(cap, up ? above : below), up };
}

// Mounted in the body portal so the new-chat scroll area cannot clip the menu.
export function PickerMenu({ pop, kind, children }: {
  pop: ReturnType<typeof usePopover<HTMLDivElement>>; kind: Picker; children: ReactNode;
}) {
  const { ref, triggerRef, setOpen } = pop;
  useLayoutEffect(() => {
    const panel = ref.current, trigger = triggerRef.current;
    if (!panel || !trigger) return;
    const viewport = window.visualViewport;
    const position = () => {
      const box = pickerPosition(kind, trigger.getBoundingClientRect(), viewport ?? {
        width: window.innerWidth, height: window.innerHeight, offsetLeft: 0, offsetTop: 0,
      });
      Object.assign(panel.style, {
        left: box.left + 'px', top: box.top + 'px', width: box.width + 'px',
        maxHeight: box.maxHeight + 'px', translate: box.up ? '0 -100%' : 'none',
      });
    };
    position();
    // Touch users can open search deliberately without losing half the list
    // to the keyboard. Keyboard users can start typing immediately.
    const search = !matchMedia('(pointer: coarse)').matches && panel.querySelector('input');
    const selected = panel.querySelector<HTMLButtonElement>('button[aria-selected="true"]');
    (search || selected || panel.querySelector('button'))?.focus();
    const outside = (event: FocusEvent) => {
      if (event.target !== trigger && !panel.contains(event.target as Node)) setOpen(false);
    };
    const onScroll = (event: Event) => { if (!panel.contains(event.target as Node)) position(); };
    document.addEventListener('focusin', outside);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', position);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      document.removeEventListener('focusin', outside);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', position);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [kind, ref, triggerRef, setOpen]);

  return <MenuPanel label={kind === 'agent' ? 'Choose an agent' : 'Client scope'} panelRef={ref}
    className={kind === 'agent' ? 'fixed scroll-y' : 'fixed flex flex-col overflow-hidden'}>
    {children}
  </MenuPanel>;
}
