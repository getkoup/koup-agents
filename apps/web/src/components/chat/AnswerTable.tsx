'use client';

import { Fragment, Children, isValidElement, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { IconButton, Portal, Segmented, useOverlay, useToast } from '../ui';
import { AnswerChart } from './AnswerChart';
import { exportCells, reportData, series, sortedRows, type Point, type Report, type Sort } from './reportData';
import styles from './AnswerTable.module.css';

type View = 'table' | 'bars' | 'trend';
type Cell = { content: ReactNode; text: string };

function elements(children: ReactNode, tag: string) {
  return Children.toArray(children).flatMap(child =>
    isValidElement<{children?: ReactNode}>(child) && child.type === tag ? [child.props.children] : []);
}

function cellText(node: ReactNode): string {
  return Children.toArray(node).map(n => {
    if (!isValidElement<{children?: ReactNode; alt?: string}>(n)) return String(n);
    if (n.type === 'br') return ' ';
    return n.props.alt ?? cellText(n.props.children);
  }).join('');
}

function cells(row: ReactNode, tag: 'th' | 'td'): Cell[] {
  return elements(row, tag).map(content => ({ content, text: cellText(content).trim() }));
}

// Keep ReactMarkdown's sanitized cell contents, including links and inline formatting.
// The string projection is only used for sorting, charts and spreadsheet exports.
export function AnswerTable({ children }: { children?: ReactNode }) {
  const header = cells(elements(elements(children, 'thead')[0], 'tr')[0], 'th');
  const rows = elements(elements(children, 'tbody')[0], 'tr').map(row => cells(row, 'td'));
  if (!header.length || !rows.length || rows.some(r => r.length !== header.length)) {
    return <div className="overflow-auto"><table className="plain-answer">{children}</table></div>;
  }
  const data = reportData(header.map((h, i) => h.text || 'Column ' + (i + 1)), rows.map(r => r.map(c => c.text)));
  return <ReportView data={data} rows={rows} header={header} />;
}

const pageSize = 50;

function ReportView({ data, rows, header }: { data: Report; rows: Cell[][]; header: Cell[] }) {
  const [view, setView] = useState<View>('table');
  const [sort, setSort] = useState<Sort | null>(null);
  const [metric, setMetric] = useState(data.focus?.i);
  const [selected, setSelected] = useState<number | null>(null);
  const [selectedDate, setSelectedDate] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const close = () => setExpanded(false);
  const overlay = useOverlay(expanded, close);
  const toast = useToast();
  const options = [{ id: 'table' as const, label: 'Table', icon: 'table' },
    ...(data.compare ? [{ id: 'bars' as const, label: 'Compare', icon: 'bars' }] : []),
    ...(data.trend ? [{ id: 'trend' as const, label: 'Trend', icon: 'trend' }] : [])];
  const order = sort && view === 'table' ? sortedRows(data, sort) : data.body;
  const defaultRow = data.total ?? data.body[0];
  const trendRow = selected ?? defaultRow;
  const transposed = view === 'trend' && data.across;
  const current = transposed ? trendRow : metric;
  const choices = transposed ? [defaultRow, ...data.body.filter(i => i !== defaultRow)].map(i => ({ i, name: data.labels[i] })) : data.metrics;
  const chartPoints = view === 'table' ? [] : series(data, view, metric, trendRow);
  const exportOrder = view === 'bars' ? chartPoints.map(p => p.id) : order;
  const start = page * pageSize;
  const paged = view !== 'trend' && order.length > pageSize;
  const toggleRow = (i: number) => { setSelected(selected === i ? null : i); setSelectedDate(null); };

  function switchView(next: View) {
    setView(next);
    setPage(0);
    setSelectedDate(null);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(exportCells(data, exportOrder, 'tsv'));
      toast('ok', 'Table copied for pasting into a spreadsheet');
    } catch {
      toast('danger', 'Clipboard unavailable. Download the CSV instead.');
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob(['\uFEFF', exportCells(data, exportOrder, 'csv')], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'koup-report.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function content(full: boolean) {
    const compactTrend = data.trend && (data.total !== null || !data.across || data.body.length === 1);
    return (
      <div className={styles.report} data-expanded={full}>
        <div className={styles.toolbar}>
          {options.length > 1 ? <Segmented<View> size="sm" label="Report view" value={view} onChange={switchView} options={options} />
            : <span className="inline-flex items-center gap-1.5 pl-1 text-[13px] font-medium text-muted"><Icon name="table" size={15} />Table</span>}
          <div className="flex">
            <IconButton size="sm" label="Copy table" onClick={copy}><Icon name="copy" size={15} /></IconButton>
            <IconButton size="sm" label="Download CSV" onClick={download}><Icon name="download" size={16} /></IconButton>
            <IconButton size="sm" label={full ? 'Close expanded report' : 'Expand report'} onClick={() => setExpanded(!full)}>
              <Icon name={full ? 'x' : 'expand'} size={15} />
            </IconButton>
          </div>
        </div>
        {view === 'table' ? <>
          {compactTrend && <TrendPreview points={series(data, 'trend', metric, defaultRow)}
            label={data.across ? data.labels[defaultRow] : data.headers[metric]}
            open={() => { setSelected(null); switchView('trend'); }} />}
          <DataGrid key={page} data={data} header={header} rows={rows} sort={sort} changeSort={next => { setSort(next); setPage(0); }}
            order={order.slice(start, start + pageSize)} selected={selected} toggleRow={toggleRow}
            showTrend={data.across && data.trend ? () => switchView('trend') : undefined} />
        </> : <>
          <div className={styles.chartHeader}>
            <span>{transposed ? data.headers[data.label] : 'Measure'}</span>
            <select aria-label={transposed ? 'Trend series' : 'Chart measure'} value={current}
              onChange={e => {
                const value = Number(e.target.value);
                if (transposed) setSelected(value === defaultRow ? null : value);
                else setMetric(value);
                setSelectedDate(null); setPage(0);
              }}>
              {choices.map(c => <option key={c.i} value={c.i}>{c.name}</option>)}
            </select>
            {transposed && selectedDate !== null && data.compare && data.columns[selectedDate].chartable &&
              <button type="button" className={styles.link} onClick={() => { setMetric(selectedDate); switchView('bars'); }}>
                Compare {data.headers[selectedDate]} <Icon name="arrowRight" size={14} />
              </button>}
          </div>
          <div className={styles.chartScroll} key={metric + ':' + page}>
            <AnswerChart mode={view} points={chartPoints.slice(start, start + pageSize)}
              title={transposed ? data.labels[trendRow] : data.headers[metric]}
              selectedId={transposed ? selectedDate : selected}
              onSelect={transposed ? i => setSelectedDate(selectedDate === i ? null : i) : toggleRow} />
          </div>
          {!transposed && selected !== null && <Details data={data} row={selected} close={() => toggleRow(selected)}
            trend={data.across && data.trend ? () => switchView('trend') : undefined} />}
        </>}
        {paged && <div className={styles.pager}>
          <span aria-live="polite">{start + 1}–{Math.min(start + pageSize, order.length)} of {order.length}</span>
          <IconButton label="Previous rows" disabled={!page} onClick={() => { setSelected(null); setPage(page - 1); }}><Icon name="chevronLeft" /></IconButton>
          <IconButton label="Next rows" disabled={start + pageSize >= order.length} onClick={() => { setSelected(null); setPage(page + 1); }}><Icon name="chevron" /></IconButton>
        </div>}
      </div>
    );
  }

  return (
    <div className={styles.frame}>
      {content(false)}
      {expanded && <Portal>
        <div className={styles.shade} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
          <div ref={overlay} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Expanded report" className={'md ' + styles.dialog}>{content(true)}</div>
        </div>
      </Portal>}
    </div>
  );
}

function TrendPreview({ points, label, open }: { points: Point[]; label: string; open: () => void }) {
  const first = points[0], last = points[points.length - 1];
  if (points.length < 2 || first.value === null || last.value === null || points.some(p => p.value === null)) return null;
  const values = points.map(p => Number(p.value));
  const min = Math.min(...values), max = Math.max(...values);
  const xy = values.map((v, i) => [3 + 76 * i / (points.length - 1), max === min ? 14 : 24 - 20 * (v - min) / (max - min)]);
  return (
    <button type="button" className={styles.preview} onClick={open} title="Open trend">
      <span className={styles.previewLabel}>{label}</span>
      <span className={styles.period}>{first.label} – {last.label}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5 font-medium">{first.display}<Icon name="arrowRight" size={13} className="text-muted" />{last.display}</span>
      <svg viewBox="0 0 82 28" width="82" height="28" aria-hidden="true">
        <polyline points={xy.map(p => p.join(',')).join(' ')} stroke="currentColor" fill="none" strokeWidth="1.8" strokeLinejoin="round" />
        {xy.map(([cx, cy], i) => (i === 0 || i === xy.length - 1 || xy.length < 8) && <circle key={i} cx={cx} cy={cy} r="2.5" fill="currentColor" />)}
      </svg>
    </button>
  );
}

function Details({ data, row, close, trend }: { data: Report; row: number; close?: () => void; trend?: () => void }) {
  return (
    <div className={styles.details}>
      {(close || trend) && <div className="mb-1 flex items-center gap-2 font-medium">
        <span className="mr-auto">{data.labels[row]}</span>
        {trend && <button type="button" className={styles.link} onClick={trend}>Trend <Icon name="trend" size={14} /></button>}
        {close && <IconButton size="sm" label="Close details" onClick={close}><Icon name="x" size={14} /></IconButton>}
      </div>}
      <dl>{data.headers.map((name, i) => i === data.label ? null :
        <div key={i}><dt>{name}</dt><dd>{data.cells[row][i] || '—'}</dd></div>)}</dl>
    </div>
  );
}

type GridProps = {
  data: Report; rows: Cell[][]; header: Cell[]; order: number[];
  sort: Sort | null; changeSort: (s: Sort | null) => void;
  selected: number | null; toggleRow: (i: number) => void; showTrend?: () => void;
};

function DataGrid({ data, rows, header, sort, changeSort, order, selected, toggleRow, showTrend }: GridProps) {
  const bar = data.compare ? data.focus : undefined;
  const peak = bar ? data.body.reduce((max, i) => Math.max(max, bar.values[i] ?? 0), 0) : 0;
  const paint = bar && peak > 0 && !bar.values.some(n => n !== null && n < 0);
  function sortColumn(i: number) {
    const numeric = data.columns[i].numeric;
    if (sort?.column !== i) changeSort({ column: i, descending: numeric });
    else changeSort(sort.descending === numeric ? { column: i, descending: !numeric } : null);
  }
  function line(i: number) {
    const aggregate = i === data.total;
    const canOpen = !aggregate && header.length > 1;
    return (
      <Fragment key={i}>
        <tr data-open={canOpen && selected === i}>
          {rows[i].map((cell, j) => {
            const value = bar?.values[i];
            const width = paint && j === bar?.i && value && !aggregate ? value / peak * 100 : 0;
            return <td key={j} data-number={data.columns[j].numeric} data-metric={bar?.i === j}>
              {j === data.label && canOpen ? <div className={styles.name}>
                <button className="focus-ring-inset" type="button" aria-expanded={selected === i} onClick={() => toggleRow(i)}
                  title="View details" aria-label={'View details for ' + data.labels[i]}>
                  <Icon name={selected === i ? 'chevronDown' : 'chevron'} size={13} />
                </button>
                <span>{cell.content}</span>
              </div> : width ? <span className={styles.meter}>
                <span aria-hidden="true" style={{width: width + '%'}} /><span>{cell.content}</span>
              </span> : cell.content}
            </td>;
          })}
        </tr>
        {canOpen && selected === i && <tr className={styles.extra}><td colSpan={header.length}>
          <Details data={data} row={i} trend={showTrend} />
        </td></tr>}
      </Fragment>
    );
  }

  return (
    <div className={styles.grid} tabIndex={0} role="region" aria-label="Report data">
      <table>
        <thead><tr>{header.map((h, i) => {
          const active = sort?.column === i;
          return <th key={i} scope="col" data-number={data.columns[i].numeric}
            aria-sort={active ? sort.descending ? 'descending' : 'ascending' : 'none'}>
            <div className={styles.heading}>
              <span>{h.content || data.headers[i]}</span>
              <button type="button" onClick={() => sortColumn(i)} title={'Sort by ' + data.headers[i]}
                aria-label={'Sort by ' + data.headers[i]} className="focus-ring-inset">
                <Icon name={active ? sort.descending ? 'arrowDown' : 'arrowUp' : 'chevronUpDown'} size={12} />
              </button>
            </div>
          </th>;
        })}</tr></thead>
        <tbody>{order.map(line)}</tbody>
        {data.total !== null && <tfoot>{line(data.total)}</tfoot>}
      </table>
    </div>
  );
}
