'use client';

import { Children, createContext, isValidElement, useContext, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { IconButton, Modal, Portal, Segmented, useOverlay, useToast } from '../ui';
import { AnswerChart } from './AnswerChart';
import { exportCells, reportData, series, sortedRows, type Point, type Report, type Sort } from './reportData';
import styles from './AnswerTable.module.css';

// Supplemental records are supplied by the owning answer. The table itself only knows displayed cells.
interface RowDetails {
  (headers: string[], values: string[], columnIndex?: number): ReactNode;
  canOpen?: (headers: string[], values: string[], column: number) => boolean;
}
export const RowDetailsContext = createContext<RowDetails | null>(null);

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

// Markdown links use a custom component with href, sometimes inside strong/em.
function hasControl(content: ReactNode): boolean {
  return Children.toArray(content).some(child =>
    isValidElement<{ children?: ReactNode; href?: string }>(child) &&
    (child.type === 'a' || child.type === 'button' || child.props.href != null || hasControl(child.props.children)));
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
  const measureSelect = useRef<HTMLSelectElement>(null);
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

  function showTrend(row: number) {
    setSelected(row);
    switchView('trend');
    // The initiating button disappears when switching to the trend chart.
    requestAnimationFrame(() => measureSelect.current?.focus());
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
            order={order.slice(start, start + pageSize)} selected={selected} live={live}
            showTrend={!live && data.across && data.trend ? showTrend : undefined} />
        </> : <>
          <div className={styles.chartHeader}>
            <span>{transposed ? data.headers[data.label] : 'Measure'}</span>
            <select ref={!expanded || full ? measureSelect : undefined} aria-label={transposed ? 'Trend series' : 'Chart measure'} value={current}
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
          {!transposed && selected !== null && (!expanded || full) && <AnswerDetails key={selected} data={data} rows={rows} row={selected} close={() => toggleRow(selected)}
            trend={data.across && data.trend ? () => showTrend(selected) : undefined} />}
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

export function AnswerDetails({ data, rows, row, columnIndex, close, trend }: Pick<TableData, 'data' | 'rows'> & {
  row: number; columnIndex?: number; close?: () => void; trend?: () => void;
}) {
  const supplemental = useContext(RowDetailsContext);
  const linked = supplemental?.(data.headers, data.cells[row], columnIndex);
  const fields = data.headers.map((name, i) => ({ name, value: rows[row][i].text ? rows[row][i].content : '—' }));
  return (
    <div className={close ? styles.chartDetails : undefined}>
      {(close || trend) && <div className={styles.detailHeader}>
        {close && <span>Row details</span>}
        {trend && <button type="button" className={styles.link} onClick={trend}>Trend <Icon name="trend" size={14} /></button>}
        {close && <IconButton size="sm" label="Close details" onClick={close}><Icon name="x" size={14} /></IconButton>}
      </div>}
      {linked && !close ? <>
        {linked}
        <details className="mt-4 border-t border-line pt-3 text-sm">
          <summary className="cursor-pointer pb-2 text-muted">Original row</summary>
          <RowFields columnIndex={columnIndex} fields={fields} />
        </details>
      </> : <RowFields columnIndex={columnIndex} fields={fields}>{linked}</RowFields>}
    </div>
  );
}

export function RowFields({ fields, columnIndex, children }: {
  fields: { name: string; value: ReactNode }[]; columnIndex?: number; children?: ReactNode;
}) {
  return (
    <div className={styles.details}>
      <dl className={styles.fields}>{fields.map(({ name, value }, i) =>
        <div key={i} aria-current={i === columnIndex || undefined}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
      {children}
    </div>
  );
}

type GridState = {
  order: number[]; sort: Sort | null; changeSort: (s: Sort | null) => void;
  selected?: number | null;
};

export function AnswerGrid({ data, rows, header, showTrend, live, ...state }: TableData & GridState & {
  showTrend?: (row: number) => void; live?: boolean;
}) {
  const supplemental = useContext(RowDetailsContext);
  const bar = data.compare ? data.focus : undefined;
  const peak = bar ? data.body.reduce((max, i) => Math.max(max, bar.values[i] ?? 0), 0) : 0;
  const paint = bar && peak > 0 && !bar.values.some(n => n !== null && n < 0);
  return <RowGrid {...state} label="Report data" total={data.total}
    columns={data.columns.map(({ name, numeric }, i) => ({ name, numeric, content: header[i].content }))}
    rowLabel={i => data.labels[i]} dataValue={(row, column) => data.cells[row][column]}
    renderCells={(i, openMetric) => rows[i].map((cell, j) => {
      const value = bar?.values[i];
      const width = paint && j === bar?.i && value && i !== data.total ? value / peak * 100 : 0;
      const column = data.columns[j];
      // Validate this count independently of any text or missing values in other rows.
      const clickable = supplemental && !live && /^(bookings|leads|contacts)$/i.test(column.name)
        && column.values[i] !== null && /^[\d,]+(?:\.0+)?$/.test(cell.text) && !hasControl(cell.content)
        && (supplemental.canOpen?.(data.headers, data.cells[i], j) ?? true);
      const content = clickable ? <button type="button" className={styles.metric} aria-haspopup="dialog"
        aria-label={`${cell.text} ${column.name} for ${data.labels[i] || 'row ' + (i + 1)}`} onClick={() => openMetric(j)}>
        {cell.content}
      </button> : cell.content;
      return <td key={j} data-number={column.numeric} data-metric={bar?.i === j}>
        {j === data.label ? <div className={styles.name}>{content}</div>
          : width ? <span className={styles.meter}>
            <span aria-hidden="true" style={{width: width + '%'}} /><span>{content}</span>
          </span> : content}
      </td>;
    })}
    renderDetails={(i, columnIndex) => <AnswerDetails data={data} rows={rows} row={i} columnIndex={columnIndex}
      trend={showTrend && (() => showTrend(i))} />} />;
}

// Use source indices throughout, even when rows move during sorting or paging.
type GridProps = GridState & {
  label: string; columns: { name: string; numeric?: boolean; content?: ReactNode }[]; total?: number | null;
  rowLabel: (i: number) => string;
  dataValue?: (i: number, column: number) => string;
  renderCells: (i: number, openMetric: (columnIndex: number) => void) => ReactNode;
  renderDetails: (i: number, columnIndex?: number) => ReactNode;
};

export function RowGrid({ label, columns, total, rowLabel, renderCells, renderDetails,
  sort, changeSort, order, selected, dataValue }: GridProps) {
  // Dialog state belongs only to the grid that opened it, independent of chart selection.
  const [details, setDetails] = useState<{ row: number; columnIndex?: number } | null>(null);
  function name(i: number) { return rowLabel(i) || 'row ' + (i + 1); }
  function sortColumn(i: number) {
    const numeric = !!columns[i].numeric;
    if (sort?.column !== i) changeSort({ column: i, descending: numeric });
    else changeSort(sort.descending === numeric ? { column: i, descending: !numeric } : null);
  }
  function line(i: number) {
    return (
      <tr key={i} data-selected={selected === i}>
        {renderCells(i, columnIndex => setDetails({ row: i, columnIndex }))}
        <td className={styles.action}>
          <button className={styles.view} type="button" aria-haspopup="dialog"
            aria-label={'View row details for ' + name(i)} onClick={() => setDetails({ row: i })}>
            View<Icon name="chevron" size={13} />
          </button>
        </td>
      </tr>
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
      {details && (details.row === total || order.includes(details.row)) && <Modal wide open onClose={() => setDetails(null)}
        title={details.columnIndex === undefined || !dataValue ? 'Row details' : columns[details.columnIndex].name + ' · ' + dataValue(details.row, details.columnIndex)}
        description={<span className="line-clamp-2 [overflow-wrap:anywhere]">{name(details.row)}</span>}>
        {renderDetails(details.row, details.columnIndex)}
      </Modal>}
    </div>
  );
}
