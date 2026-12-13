import type { SVGProps } from 'react';

/** Single-path line icons on a 24px grid. */
const P: Record<string, string> = {
  plus: 'M12 5v14M5 12h14',
  chat: 'M20 12.5a7.5 7.5 0 0 1-10.9 6.7L4.5 20l.9-4.3A7.5 7.5 0 1 1 20 12.5z',
  chats: 'M15.5 9.5a6 6 0 0 1-8.7 5.4L3.5 16l.8-3.2A6 6 0 1 1 15.5 9.5zM9.5 17.6a6 6 0 0 0 8.7 1.3l2.3.6-.6-2.6a6 6 0 0 0-1.6-6.6',
  bookmark: 'M6 20.5V5a1.5 1.5 0 0 1 1.5-1.5h9A1.5 1.5 0 0 1 18 5v15.5l-6-4z',
  board: 'M4 5.5h4.5v13H4zM10 5.5h4.5v8.5H10zM16 5.5h4v10.5h-4z',
  shield: 'M12 3.5l7 2.8v5.1c0 4.3-2.9 7.6-7 9.1-4.1-1.5-7-4.8-7-9.1V6.3l7-2.8zM9 12l2.2 2.2L15.5 10',
  group: 'M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H11l-4.5 3.5V16A2.5 2.5 0 0 1 4 13.5z',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM19.4 13.5l1.6 1.2-1.8 3.1-1.9-.6a7.4 7.4 0 0 1-2.1 1.2l-.4 2h-3.6l-.4-2a7.4 7.4 0 0 1-2.1-1.2l-1.9.6-1.8-3.1 1.6-1.2a7.5 7.5 0 0 1 0-2.9L3 9.3l1.8-3.1 1.9.6a7.4 7.4 0 0 1 2.1-1.2l.4-2h3.6l.4 2a7.4 7.4 0 0 1 2.1 1.2l1.9-.6L21 9.3l-1.6 1.2a7.5 7.5 0 0 1 0 3z',
  sidebar: 'M4 5.5h16v13H4zM9.5 5.5v13',
  menu: 'M4 7h16M4 12h16M4 17h16',
  x: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  arrowUp: 'M12 19V5.5M6 11.5l6-6 6 6',
  arrowDown: 'M12 5v13.5M6 12.5l6 6 6-6',
  arrowRight: 'M5 12h13.5M12.5 6l6 6-6 6',
  arrowLeft: 'M19 12H5.5M11.5 6l-6 6 6 6',
  stop: 'M8 8h8v8H8z',
  chevron: 'M9.5 6l6 6-6 6',
  chevronLeft: 'M14.5 6l-6 6 6 6',
  chevronDown: 'M6 9.5l6 6 6-6',
  chevronUpDown: 'M8 9.5l4-4 4 4M8 14.5l4 4 4-4',
  sun: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z',
  monitor: 'M3.5 5h17v11h-17zM9 20h6M12 16v4',
  lock: 'M6.5 10.5h11v9h-11zM8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5',
  tool: 'M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-2.5-.5-.5-2.5z',
  route: 'M6 5.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM18 15.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM7.5 7h6a3 3 0 0 1 0 6h-3a3 3 0 0 0 0 6h6',
  clock: 'M12 7.5V12l3 2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
  edit: 'M4.5 19.5h4l10-10-4-4-10 10zM13 7l4 4',
  archive: 'M4 5.5h16v3.5H4zM5.5 9v9.5h13V9M10 12.5h4',
  alert: 'M12 4l8.7 15H3.3zM12 10v4M12 16.8v.2',
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11v5.5M12 7.8v.2',
  refresh: 'M19.5 11a7.5 7.5 0 1 0-2 5.6M19.5 4.5V11H13',
  play: 'M8 5.5l10.5 6.5L8 18.5z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  checkCircle: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM8.5 12.2l2.5 2.5 4.5-5',
  xCircle: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6',
  circle: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
  users: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3.5 19.5c0-3 2.4-5 5.5-5s5.5 2 5.5 5M15.5 5.2a3 3 0 0 1 0 5.6M17.5 14.6c1.9.5 3 2.2 3 4.9',
  user: 'M12 11.5a3.75 3.75 0 1 0 0-7.5 3.75 3.75 0 0 0 0 7.5zM4.5 20c0-3.6 3.3-5.5 7.5-5.5s7.5 1.9 7.5 5.5',
  external: 'M14 4.5h5.5V10M19.5 4.5l-8.5 8.5M18 13.5v6H4.5V6h6',
  power: 'M12 3.5v8M7 6.6a7 7 0 1 0 10 0',
  logout: 'M10 4.5H5v15h5M15 8l4 4-4 4M19 12H9.5',
  filter: 'M4.5 6h15M7.5 12h9M10.5 18h3',
  copy: 'M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20',
  sparkle: 'M12 3.5c.7 4.2 1.8 5.3 6 6-4.2.7-5.3 1.8-6 6-.7-4.2-1.8-5.3-6-6 4.2-.7 5.3-1.8 6-6z',
  bot: 'M7 8.5h10a2.5 2.5 0 0 1 2.5 2.5v5A2.5 2.5 0 0 1 17 18.5H7A2.5 2.5 0 0 1 4.5 16v-5A2.5 2.5 0 0 1 7 8.5zM12 8.5V5M9.5 13h.01M14.5 13h.01',
  key: 'M8.5 15.5a4 4 0 1 1 3.7-5.5H20v3h-2v2.5h-3V13h-2.8a4 4 0 0 1-3.7 2.5z',
  calendar: 'M4.5 6.5h15v13h-15zM4.5 10.5h15M8.5 4v4M15.5 4v4',
  keyboard: 'M3.5 6.5h17v11h-17zM7 10h.01M10.5 10h.01M14 10h.01M17.5 10h.01M8 14h8',
  layers: 'M12 4l8.5 4.5L12 13 3.5 8.5zM3.5 12.5L12 17l8.5-4.5M3.5 16L12 20.5l8.5-4.5',
  brush: 'M14.5 4.5l5 5-7.5 7.5-5-5zM7 12l-2.5 2.5c-1 1-1 3 0 4s3 1 4 0L11 16',
  doc: 'M6.5 3.5h7.5l4 4v13h-11.5zM14 3.5v4h4M9.5 12h5M9.5 15.5h5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  hand: 'M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11.5V5a1.5 1.5 0 0 1 3 0v6.5M14 11.5V6.5a1.5 1.5 0 0 1 3 0V14c0 3.6-2.4 6.5-6 6.5-2.4 0-3.8-1.1-5-3l-2.2-3.6a1.5 1.5 0 0 1 2.6-1.5L8 13.5',
  table: 'M3 4h18v16H3zM3 9h18M3 14.5h18M10 9v11',
  bars: 'M4 4v16M4 6h15v2H4M4 11h10v2H4M4 16h6v2H4',
  trend: 'M3 17l6-6 4 3 8-9M15 5h6v6',
  expand: 'M4 10V4h6M14 4h6v6M20 14v6h-6M10 20H4v-6',
  download: 'M12 3v12M7 10l5 5 5-5M4 15v5h16v-5',
  chart: 'M4.5 19.5h15M7 16v-4.5M11.5 16V8M16 16v-6M20 5.5l-4 3-3-2-5 4',
  send: 'M12 19V5.5M6 11.5l6-6 6 6',
  dot: 'M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3z',
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 16, strokeWidth = 1.6, ...rest }: { name: IconName | string; size?: number; strokeWidth?: number } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      <path d={P[name] ?? ''} />
    </svg>
  );
}

/** The Koup mark: a quiet geometric glyph, not a letter tile. */
export function KoupMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" className={className}>
      <circle cx="8" cy="8" r="3.2" fill="currentColor" />
      <circle cx="16" cy="8" r="3.2" fill="currentColor" opacity="0.55" />
      <circle cx="8" cy="16" r="3.2" fill="currentColor" opacity="0.55" />
      <circle cx="16" cy="16" r="3.2" fill="currentColor" opacity="0.3" />
    </svg>
  );
}
