'use client';

import { Fragment, Children, createContext, isValidElement, useContext, useId, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { IconButton, Portal, Segmented, useOverlay, useToast } from '../ui';
import { AnswerChart } from './AnswerChart';
import { exportCells, reportData, series, sortedRows, type Point, type Report, type Sort } from './reportData';
import styles from './AnswerTable.module.css';

// Supplemental records are supplied by the owning answer. The table itself only knows displayed cells.
export const RowDetailsContext = createContext<((headers: string[], values: string[]) => ReactNode) | null>(null);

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
// Keep controls out of the string projection used for sorting, charts, exports and record lookup.
export function AnswerTable({ children, live }: { children?: ReactNode; live?: boolean }) {
  const header = cells(elements(elements(children, 'thead')[0], 'tr')[0], 'th');
  const rows = elements(elements(children, 'tbody')[0], 'tr').map(row => cells(row, 'td'));
  if (!header.length || !rows.length || rows.some(r => r.length !== header.length)) {
    return <div className="overflow-auto"><table className="plain-answer">{children}</table></div>;
  }
  const data = reportData(header.map((h, i) => h.text || 'Column ' + (i + 1)), rows.map(r => r.map(c => c.text)));
  return <ReportView key={JSON.stringify(data.headers)} data={data} rows={rows} header={header} live={live} />;
}

const pageSize = 50;

function selectedPage(order: number[], row: number | null) {
  return row === null ? 0 : Math.floor(Math.max(0, order.indexOf(row)) / pageSize);
}

type TableData = { data: Report; rows: Cell[][]; header: Cell[] };

function ReportView({ data, rows, header, live }: TableData & { live?: boolean }) {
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

  function switchView(next: View, measure = metric) {
    // A rollup can have its own across-column trend, but is never a bar or date point.
    if (selected === data.total && (next === 'bars' || (next === 'trend' && !data.across))) setSelected(null);
    const nextOrder = next === 'bars' ? sortedRows(data, { column: measure, descending: true }) : sortedRows(data, sort);
    setView(next);
    setPage(next === 'trend' ? 0 : selectedPage(nextOrder, selected));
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
        {!live && <div className={styles.toolbar}>
          {options.length > 1 ? <Segmented<View> size="sm" label="Report view" value={view} onChange={switchView} options={options} />
            : <span className="inline-flex items-center gap-1.5 pl-1 text-[13px] font-medium text-muted"><Icon name="table" size={15} />Table</span>}
          <div className="flex">
            <IconButton size="sm" label="Copy table" onClick={copy}><Icon name="copy" size={15} /></IconButton>
            <IconButton size="sm" label="Download CSV" onClick={download}><Icon name="download" size={16} /></IconButton>
            <IconButton size="sm" label={full ? 'Close expanded report' : 'Expand report'} onClick={() => setExpanded(!full)}>
              <Icon name={full ? 'x' : 'expand'} size={15} />
            </IconButton>
          </div>
        </div>}
        {view === 'table' ? <>
          {!live && compactTrend && <TrendPreview points={series(data, 'trend', metric, defaultRow)}
            label={data.across ? data.labels[defaultRow] : data.headers[metric]}
            open={() => { setSelected(null); switchView('trend'); }} />}
          <AnswerGrid key={page} data={data} header={header} rows={rows} sort={sort} changeSort={next => { setSort(next); setPage(selectedPage(sortedRows(data, next), selected)); }}
            order={order.slice(start, start + pageSize)} selected={expanded && !full ? null : selected} toggleRow={toggleRow}
            showTrend={!live && data.across && data.trend ? () => switchView('trend') : undefined} />
        </> : <>
          <div className={styles.chartHeader}>
            <span>{transposed ? data.headers[data.label] : 'Measure'}</span>
            <select aria-label={transposed ? 'Trend series' : 'Chart measure'} value={current}
              onChange={e => {
                const value = Number(e.target.value);
                if (transposed) setSelected(value === defaultRow ? null : value);
                else setMetric(value);
                setSelectedDate(null);
                setPage(view === 'bars' ? selectedPage(sortedRows(data, { column: value, descending: true }), selected) : 0);
              }}>
              {choices.map(c => <option key={c.i} value={c.i}>{c.name}</option>)}
            </select>
            {transposed && selectedDate !== null && data.compare && data.columns[selectedDate].chartable &&
              <button type="button" className={styles.link} onClick={() => { setMetric(selectedDate); switchView('bars', selectedDate); }}>
                Compare {data.headers[selectedDate]} <Icon name="arrowRight" size={14} />
              </button>}
          </div>
          <div className={styles.chartScroll} key={metric + ':' + page}>
            <AnswerChart mode={view} points={chartPoints.slice(start, start + pageSize)}
              title={transposed ? data.labels[trendRow] : data.headers[metric]}
              selectedId={transposed ? selectedDate : selected}
              onSelect={transposed ? i => setSelectedDate(selectedDate === i ? null : i) : toggleRow} />
          </div>
          {!transposed && selected !== null && (!expanded || full) && <Details key={selected} data={data} rows={rows} row={selected} close={() => toggleRow(selected)}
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

function Details({ data, rows, row, close, trend }: Pick<TableData, 'data' | 'rows'> & {
  row: number; close?: () => void; trend?: () => void;
}) {
  const supplemental = useContext(RowDetailsContext);
  return (
    <RowFields fields={data.headers.map((name, i) => ({ name, value: rows[row][i].text ? rows[row][i].content : '—' }))}
      actions={<>
        {trend && <button type="button" className={styles.link} onClick={trend}>Trend <Icon name="trend" size={14} /></button>}
        {close && <IconButton size="sm" label="Close details" onClick={close}><Icon name="x" size={14} /></IconButton>}
      </>}>
      {supplemental?.(data.headers, data.cells[row])}
    </RowFields>
  );
}

export function RowFields({ fields, actions, children }: {
  fields: { name: string; value: ReactNode }[]; actions?: ReactNode; children?: ReactNode;
}) {
  return (
    <div className={styles.details}>
      <div className={styles.detailHeader}><span className="mr-auto">Row details</span>{actions}</div>
      <dl className={styles.fields}>{fields.map(({ name, value }, i) =>
        <div key={i}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      {children}
    </div>
  );
}

type GridState = {
  order: number[]; sort: Sort | null; changeSort: (s: Sort | null) => void;
  selected: number | null; toggleRow: (i: number) => void;
};

export function AnswerGrid({ data, rows, header, showTrend, ...state }: TableData & GridState & { showTrend?: () => void }) {
  const bar = data.compare ? data.focus : undefined;
  const peak = bar ? data.body.reduce((max, i) => Math.max(max, bar.values[i] ?? 0), 0) : 0;
  const paint = bar && peak > 0 && !bar.values.some(n => n !== null && n < 0);
  return <RowGrid {...state} label="Report data" total={data.total}
    columns={data.columns.map(({ name, numeric }, i) => ({ name, numeric, content: header[i].content }))}
    rowLabel={i => data.labels[i]}
    renderCells={i => rows[i].map((cell, j) => {
      const value = bar?.values[i];
      const width = paint && j === bar?.i && value && i !== data.total ? value / peak * 100 : 0;
      return <td key={j} data-number={data.columns[j].numeric} data-metric={bar?.i === j}>
        {j === data.label ? <div className={styles.name}>{cell.content}</div>
          : width ? <span className={styles.meter}>
            <span aria-hidden="true" style={{width: width + '%'}} /><span>{cell.content}</span>
          </span> : cell.content}
      </td>;
    })}
    renderDetails={i => <Details data={data} rows={rows} row={i} trend={showTrend} />} />;
}

// Use source indices throughout, even when rows move during sorting or paging.
type GridProps = GridState & {
  label: string; columns: { name: string; numeric?: boolean; content?: ReactNode }[]; total?: number | null;
  rowLabel: (i: number) => string; renderCells: (i: number) => ReactNode; renderDetails: (i: number) => ReactNode;
};

// Opening the sticky total can place its details far below the viewport. Scroll
// only this grid and keep the triggering row in sight for keyboard users.
function revealDetails(row: HTMLTableRowElement | null) {
  const table = row?.closest('table');
  const grid = table?.parentElement;
  const trigger = row?.previousElementSibling;
  if (!row || !table || !grid || !trigger || grid.scrollHeight <= grid.clientHeight) return;
  const bounds = grid.getBoundingClientRect();
  const top = bounds.top + (table.tHead?.offsetHeight ?? 0);
  const bottom = bounds.bottom - (row.parentElement === table.tFoot ? 0 : table.tFoot?.offsetHeight ?? 0);
  const overflow = row.getBoundingClientRect().bottom - bottom;
  grid.scrollTop += Math.min(trigger.getBoundingClientRect().top - top, Math.max(0, overflow));
}

export function RowGrid({ label, columns, total, rowLabel, renderCells, renderDetails,
  sort, changeSort, order, selected, toggleRow }: GridProps) {
  const id = useId();
  function sortColumn(i: number) {
    const numeric = !!columns[i].numeric;
    if (sort?.column !== i) changeSort({ column: i, descending: numeric });
    else changeSort(sort.descending === numeric ? { column: i, descending: !numeric } : null);
  }
  function line(i: number) {
    const open = selected === i;
    const target = id + '-' + i;
    const action = open ? 'Hide' : 'View';
    return (
      <Fragment key={i}>
        <tr data-open={open}>
          {renderCells(i)}
          <td className={styles.action}>
            <button className={styles.view} type="button" aria-expanded={open} aria-controls={open ? target : undefined}
              aria-label={action + ' row details for ' + (rowLabel(i) || 'row ' + (i + 1))} onClick={() => toggleRow(i)}>
              {action}<Icon name="chevronDown" size={13} />
            </button>
          </td>
        </tr>
        {open && <tr className={styles.extra} id={target} ref={revealDetails}><td colSpan={columns.length + 1}>
          {renderDetails(i)}
        </td></tr>}
      </Fragment>
    );
  }

  return (
    <div className={styles.grid} tabIndex={0} role="region" aria-label={label}>
      <table className={styles.table}>
        <thead><tr>{columns.map((h, i) => {
          const active = sort?.column === i;
          return <th key={i} scope="col" data-number={h.numeric}
            aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
            <div className={styles.heading}>
              <span>{h.content || h.name}</span>
              <button type="button" onClick={() => sortColumn(i)} title={'Sort by ' + h.name}
                aria-label={'Sort by ' + h.name} className="focus-ring-inset">
                <Icon name={active ? sort.descending ? 'arrowDown' : 'arrowUp' : 'chevronUpDown'} size={12} />
              </button>
            </div>
          </th>;
        })}<th className={styles.action} scope="col">Details</th></tr></thead>
        <tbody>{order.map(line)}</tbody>
        {total != null && <tfoot>{line(total)}</tfoot>}
      </table>
    </div>
  );
}
