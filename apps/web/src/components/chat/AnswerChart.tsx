'use client';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Point } from './reportData';
import styles from './AnswerChart.module.css';

type ChartProps = {
  points: Point[];
  mode: 'bars' | 'trend';
  title: string;
  selectedId: number | null;
  onSelect: (id: number) => void;
};

function numericValues(points: Point[]) {
  return points.flatMap(({ value }) => value === null ? [] : [value]);
}

function barLayout(points: Point[]) {
  const values = numericValues(points);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const scale = 100 / (high - low || 1);
  const zero = -low * scale;
  return points.map(({ value }) => value === null ? null : {
    zero, left: value < 0 ? (value - low) * scale : zero, width: Math.abs(value) * scale,
  });
}

// Round the axis outwards. Flat series get space on both sides of the one observed value.
function trendLayout(points: Point[]) {
  const values = numericValues(points);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = min === max ? Math.abs(min) * 0.1 || 1 : 0;
  const target = values.length ? (max - min + 2 * pad) / 4 : 1;
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = ([1, 2, 2.5, 5, 10].find(n => n * unit >= target) ?? 10) * unit;
  const first = values.length ? Math.floor((min - pad) / step) : 0;
  const last = values.length ? Math.ceil((max + pad) / step) : 1;
  const divisions = last - first;
  const ticks = Array.from({ length: values.length ? divisions + 1 : 0 }, (_, i) => ({
    top: i * 100 / divisions,
    value: Number(((last - i) * step).toPrecision(15)),
  }));
  const baseline = Math.max(0, Math.min(100, last * 100 / divisions));
  const dots = points.map(({ value }, i) => ({
    x: points.length === 1 ? 50 : i * 100 / (points.length - 1),
    y: value === null ? null : (last - value / step) * 100 / divisions,
  }));

  // Close each contiguous area independently so neither path bridges a missing date.
  const segments: { line: string; area: string }[] = [];
  let line = '', start = 0;
  dots.forEach(({ x, y }, i) => {
    if (y === null) return;
    if (!line) start = x;
    line += (line ? ' L' : 'M') + x + ' ' + y;
    if (dots[i + 1]?.y == null) {
      if (start !== x) segments.push({ line, area: line + ' L' + x + ' ' + baseline + ' H' + start + ' Z' });
      line = '';
    }
  });
  return { ticks, dots, segments };
}

const axisNumber = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 15 });
function tickLabel(value: number) {
  const label = axisNumber.format(value);
  if (label.length <= 9) return label;
  const scientific = value.toExponential();
  return scientific.length < String(value).length ? scientific : String(value);
}

// Sample actual categories. Reserve space for the inward-aligned first and last labels.
function dateLayout(points: Point[], width: number) {
  const last = points.length - 1;
  if (!last) return { dates: [0], dateWidth: 100 };
  const needed = Math.max(44, ...points.map(p => p.label.length * 7));
  for (let intervals = Math.min(last, Math.floor(width / 86)); intervals > 1; intervals--) {
    const minGap = Math.floor(last / intervals) / last;
    const dateWidth = 94 * minGap / (1 + minGap);
    if (width * dateWidth / 100 >= needed) {
      const dates = Array.from({ length: intervals + 1 }, (_, i) => Math.round(i * last / intervals));
      return { dates, dateWidth };
    }
  }
  return { dates: [0, last], dateWidth: 47 };
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
  const index = buttons.indexOf(event.target);
  let next: number;
  switch (event.key) {
    case 'ArrowRight': case 'ArrowDown': next = index + 1; break;
    case 'ArrowLeft': case 'ArrowUp': next = index - 1; break;
    case 'Home': next = 0; break;
    case 'End': next = buttons.length - 1; break;
    default: return;
  }
  event.preventDefault();
  buttons[next]?.focus();
}

export function AnswerChart({ points, mode, title, selectedId, onSelect }: ChartProps) {
  const [focused, setFocused] = useState<number | null>(null);
  if (!points.length) return null;
  if (mode === 'trend' && !points.some(p => p.value !== null)) {
    return <div role="status" className="p-5 text-center text-muted">No values reported for {title}.</div>;
  }
  const entry = points.find(p => p.id === focused) ?? points.find(p => p.id === selectedId) ?? points[0];
  function actions(point: Point, preview?: (id: number) => void) {
    return {
      'aria-label': point.label + ', ' + (point.value === null ? 'No data' : point.display),
      'aria-pressed': selectedId === point.id,
      tabIndex: entry.id === point.id ? 0 : -1,
      onFocus: () => { setFocused(point.id); preview?.(point.id); },
      onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
        // Touch browsers may activate a button without focusing it. Blur dismisses its tooltip.
        if (preview) event.currentTarget.focus({ preventScroll: true });
        preview?.(point.id);
        onSelect(point.id);
      },
    };
  }
  const bars = mode === 'bars' ? barLayout(points) : null;

  return (
    <div className={styles.chart} role="group" aria-label={title} onKeyDown={moveFocus} onBlur={() => setFocused(null)}>
      {bars ? (
        <div className={styles.bars}>
          {points.map((point, i) => {
            const bar = bars[i];
            return (
              <button type="button" className={styles.row} key={point.id} {...actions(point)}>
                <span className={styles.label}>{point.label}</span>
                <span className={styles.track} aria-hidden="true">
                  {bar && <>
                    <span className={styles.zero} style={{ left: bar.zero + '%' }} />
                    <span className={styles.fill} style={{ left: bar.left + '%', width: bar.width + '%' }} />
                  </>}
                </span>
                <span className={styles.value}>{point.display}</span>
              </button>
            );
          })}
        </div>
      ) : <Trend points={points} actions={actions} />}
    </div>
  );
}

function Trend({ points, actions }: {
  points: Point[];
  actions: (point: Point, preview: (id: number) => void) => React.ButtonHTMLAttributes<HTMLButtonElement>;
}) {
  const gradient = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(220);
  const [preview, setPreview] = useState<number | null>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(plot.current!);
    return () => observer.disconnect();
  }, []);

  // A pointer can open the tooltip while the composer still has keyboard focus.
  // Consume Escape before the document shortcut can stop a running answer.
  const hasPreview = preview !== null;
  useEffect(() => {
    if (!hasPreview) return;
    const dismiss = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    };
    document.addEventListener('keydown', dismiss, true);
    return () => document.removeEventListener('keydown', dismiss, true);
  }, [hasPreview]);

  const { ticks, dots, segments } = trendLayout(points);
  const labels = ticks.map(t => tickLabel(t.value));
  const last = points.length - 1;
  const { dates, dateWidth } = dateLayout(points, width);
  const showValues = points.length <= 6 && points.every(p => p.display.length <= 8) && width / points.length >= 57;
  const active = points.findIndex(point => point.id === preview);
  const dot = dots[active];

  return (
    <div className={styles.trend} style={{ paddingLeft: Math.max(0, ...labels.map(l => l.length)) + 'ch' }}>
      <div ref={plot} className={styles.plot} onBlur={() => setPreview(null)}
        onPointerLeave={event => { if (event.pointerType !== 'touch') setPreview(null); }}>
        {ticks.map(({ top, value }, i) => (
          <div key={i} className={styles.grid} data-zero={value === 0} style={{ top: top + '%' }} aria-hidden="true">
            <span>{labels[i]}</span>
          </div>
        ))}
        <svg className={styles.lines} aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
          <defs>
            <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1" gradientUnits="objectBoundingBox">
              <stop stopColor="var(--accent)" stopOpacity=".16" />
              <stop offset="1" stopColor="var(--accent)" stopOpacity=".025" />
            </linearGradient>
          </defs>
          {segments.map(({ line, area }, i) => (
            <g key={i}>
              <path d={area} fill={`url(#${gradient})`} />
              <path d={line} stroke="var(--accent)" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round"
                vectorEffect="non-scaling-stroke" fill="none" />
            </g>
          ))}
        </svg>
        {dot && <div className={styles.guide} style={{ left: dot.x + '%' }} aria-hidden="true" />}
        {points.map((point, i) => {
          const { x, y } = dots[i];
          const left = i ? (dots[i - 1].x + x) / 2 : 0;
          const right = i === last ? 100 : (x + dots[i + 1].x) / 2;
          const marker = { left: (x - left) * 100 / (right - left) + '%' };
          const button = actions(point, setPreview);
          return (
            <button key={point.id} type="button" className={styles.hit} {...button}
              style={{ left: left + '%', width: (right - left) + '%' }}
              onPointerEnter={e => { if (e.pointerType !== 'touch') setPreview(point.id); }}>
              {y === null && button['aria-pressed'] && <span className={styles.guide}
                style={marker} />}
              {y !== null && <span className={styles.dot} data-active={i === active} data-dense={width / points.length < 14}
                style={{ ...marker, top: y + '%' }} />}
            </button>
          );
        })}
        {showValues && dots.map(({ x, y }, i) => y !== null && !dot && (
          <span key={i} className={styles.annotation} aria-hidden="true" style={{
            left: x + '%', top: y + '%',
            transform: 'translate(-' + x + '%, ' + (y < 16 ? '10px' : 'calc(-100% - 9px)') + ')',
          }}>{points[i].display}</span>
        ))}
        {dates.map(i => (
          <span key={i} className={styles.date} aria-hidden="true" style={{
            left: dots[i].x + '%', transform: `translateX(-${dots[i].x}%)`,
            maxWidth: dateWidth + '%',
          }}>{points[i].label}</span>
        ))}
        {dot && (
          <div className={styles.tooltip} aria-hidden="true" style={{
            left: dot.x + '%', transform: `translateX(-${dot.x}%)`,
            ...((dot.y ?? 100) > 50 ? { top: 6 } : { bottom: 6 }),
          }}>
            <span>{points[active].label}</span>
            <span className={styles.value}>{dot.y === null ? 'No data' : points[active].display}</span>
          </div>
        )}
      </div>
    </div>
  );
}
