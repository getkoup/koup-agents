'use client';

import { Children, createContext, isValidElement, useContext, useEffect, useId, useReducer, useRef, useState, type Dispatch, type ReactNode } from 'react';
import { Icon } from '../icons';
import { IconButton, Modal, Portal, Segmented, useOverlay, useToast } from '../ui';
import { AnswerChart } from './AnswerChart';
import { exportCells, reportData, series, sortedRows, type Report, type Sort } from './reportData';
import styles from './AnswerTable.module.css';

// Supplemental records are supplied by the owning answer. The table itself only knows displayed cells.
interface RowDetails {
  (headers: string[], values: string[], columnIndex?: number): ReactNode;
  canOpen?: (headers: string[], values: string[], column?: number) => boolean;
}
export const RowDetailsContext = createContext<RowDetails | null>(null);

type View = 'table' | 'bars' | 'trend';
type Cell = { content: ReactNode; text: string; align?: 'left' | 'right' | 'center' };

// Each open artifact owns its selection. Undefined lets the first chartable
// table claim the space. Null means the reader chose the table explicitly.
type ChartChoice = { id: string; view: Exclude<View, 'table'> } | null | undefined;
type ChartRequest = { id: string; view: View; initial?: boolean };
export function chartChoice(previous: ChartChoice, request: ChartRequest): ChartChoice {
  if (request.initial && previous !== undefined) return previous;
  if (request.view === 'table') return previous?.id === request.id ? null : previous;
  return { id: request.id, view: request.view };
}
const ChartContext = createContext<{ choice: ChartChoice; choose: Dispatch<ChartRequest> } | null>(null);
export function ArtifactCharts({ children, startWithChart }: { children: ReactNode; startWithChart: boolean }) {
  const [choice, choose] = useReducer(chartChoice, startWithChart ? undefined : null);
  return <ChartContext.Provider value={{ choice, choose }}>{children}</ChartContext.Provider>;
}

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
  return Children.toArray(row).flatMap(node => {
    if (!isValidElement<{children?: ReactNode; style?: {textAlign?: Cell['align']}}>(node) || node.type !== tag) return [];
    const content = node.props.children;
    return [{ content, text: cellText(content).trim(), align: node.props.style?.textAlign }];
  });
}

// Keep ReactMarkdown's sanitized cell contents, including links and inline formatting.
// Keep controls out of the string projection used for sorting, charts, exports and record lookup.
export function AnswerTable({ children, plain }: { children?: ReactNode; plain?: boolean }) {
  const details = useContext(RowDetailsContext);
  const header = cells(elements(elements(children, 'thead')[0], 'tr')[0], 'th');
  const rows = elements(elements(children, 'tbody')[0], 'tr').map(row => cells(row, 'td'));
  if (!header.length || !rows.length || rows.some(r => r.length !== header.length)) {
    return <div className={styles.reading}><table>{children}</table></div>;
  }
  const data = reportData(header.map((h, i) => h.text || 'Column ' + (i + 1)), rows.map(r => r.map(c => c.text)));
  if (plain || (!data.compare && !data.trend && !details)) {
    return <ReadingTable data={data} rows={rows} header={header} />;
  }
  return <ReportView key={JSON.stringify(data.headers)} data={data} rows={rows} header={header} />;
}

const pageSize = 50;

function selectedPage(order: number[], row: number | null) {
  return row === null ? 0 : Math.floor(Math.max(0, order.indexOf(row)) / pageSize);
}

type TableData = { data: Report; rows: Cell[][]; header: Cell[] };

function ReadingTable({ data, rows, header }: TableData) {
  const align = header.map((cell, i) => cell.align ?? (data.columns[i].numeric ? 'right' : 'left'));
  return <div className={styles.reading} role="region" aria-label="Table" tabIndex={0}>
    <table>
      <thead><tr>{header.map((cell, i) => <th key={i} scope="col" style={{ textAlign: align[i] }}>{cell.content}</th>)}</tr></thead>
      <tbody>{rows.map((row, r) => <tr key={r} data-total={data.total === r || undefined}>
        {row.map((cell, i) => <td key={i} data-number={data.columns[i].numeric || undefined}
          style={{ textAlign: align[i] }}>{cell.content}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function ReportView({ data, rows, header }: TableData) {
  const id = useId();
  const chart = useContext(ChartContext);
  const [localView, setLocalView] = useState<View>('table');
  const view = chart ? chart.choice?.id === id ? chart.choice.view : 'table' : localView;
  const choose = chart?.choose;
  useEffect(() => {
    if (!choose || (!data.trend && !data.compare)) return;
    choose({ id, view: data.trend ? 'trend' : 'bars', initial: true });
  }, [choose, id, data.compare, data.trend]);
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
    if (choose) choose({ id, view: next });
    else setLocalView(next);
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
    return (
      <div className={styles.report} data-expanded={full}>
        <div className={styles.toolbar}>
          {options.length > 1 ? <Segmented<View> size="sm" label="Report view" value={view} onChange={next => { if (next !== view) switchView(next); }} options={options} />
            : <span className="inline-flex items-center gap-1.5 pl-1 text-[13px] font-medium text-muted"><Icon name="table" size={15} />Table</span>}
          <div className="flex">
            <IconButton size="sm" label="Copy table" onClick={copy}><Icon name="copy" size={15} /></IconButton>
            <IconButton size="sm" label="Download CSV" onClick={download}><Icon name="download" size={16} /></IconButton>
            <IconButton size="sm" label={full ? 'Close expanded report' : 'Expand report'} onClick={() => setExpanded(!full)}>
              <Icon name={full ? 'x' : 'expand'} size={15} />
            </IconButton>
          </div>
        </div>
        {expanded && !full ? null : view === 'table' ? (
          <AnswerGrid key={page} data={data} header={header} rows={rows} sort={sort} changeSort={next => { setSort(next); setPage(selectedPage(sortedRows(data, next), selected)); }}
            order={order.slice(start, start + pageSize)} selected={selected}
            showTrend={data.across && data.trend ? showTrend : undefined} />
        ) : <>
          <div className={styles.chartHeader}>
            <span>{transposed ? data.headers[data.label] : 'Measure'}</span>
            <select ref={measureSelect} aria-label={transposed ? 'Trend series' : 'Chart measure'} value={current}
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
          {!transposed && selected !== null && <AnswerDetails key={selected} data={data} rows={rows} row={selected} close={() => toggleRow(selected)}
            trend={data.across && data.trend ? () => showTrend(selected) : undefined} />}
        </>}
        {paged && (!expanded || full) && <div className={styles.pager}>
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

export function AnswerGrid({ data, rows, header, showTrend, ...state }: TableData & GridState & {
  showTrend?: (row: number) => void;
}) {
  const supplemental = useContext(RowDetailsContext);
  const canOpen = (i: number, column?: number) => !!supplemental &&
    (supplemental.canOpen?.(data.headers, data.cells[i], column) ?? true);
  return <RowGrid {...state} label="Report data" total={data.total} canView={i => canOpen(i)}
    columns={data.columns.map(({ name, numeric }, i) => ({ name, numeric, content: header[i].content }))}
    rowLabel={i => data.labels[i]} dataValue={(row, column) => data.cells[row][column]}
    renderCells={(i, openMetric) => rows[i].map((cell, j) => {
      const column = data.columns[j];
      // Validate this count independently of any text or missing values in other rows.
      const clickable = /^(bookings|leads|contacts)$/i.test(column.name)
        && column.values[i] !== null && /^[\d,]+(?:\.0+)?$/.test(cell.text) && !hasControl(cell.content)
        && canOpen(i, j);
      const content = clickable ? <button type="button" className={styles.metric} aria-haspopup="dialog"
        aria-label={`${cell.text} ${column.name} for ${data.labels[i] || 'row ' + (i + 1)}`} onClick={() => openMetric(j)}>
        {cell.content}
      </button> : cell.content;
      return <td key={j} data-number={column.numeric} data-metric={data.focus?.i === j}>
        {j === data.label ? <div className={styles.name}>{content}</div>
         : content}
      </td>;
    })}
    renderDetails={(i, columnIndex) => <AnswerDetails data={data} rows={rows} row={i} columnIndex={columnIndex}
      trend={showTrend && (() => showTrend(i))} />} />;
}

// Use source indices throughout, even when rows move during sorting or paging.
type GridProps = GridState & {
  label: string; columns: { name: string; numeric?: boolean; content?: ReactNode }[]; total?: number | null;
  rowLabel: (i: number) => string;
  canView: (i: number) => boolean;
  dataValue?: (i: number, column: number) => string;
  renderCells: (i: number, openMetric: (columnIndex: number) => void) => ReactNode;
  renderDetails: (i: number, columnIndex?: number) => ReactNode;
};

export function RowGrid({ label, columns, total, rowLabel, renderCells, renderDetails, canView,
  sort, changeSort, order, selected, dataValue }: GridProps) {
  // Dialog state belongs only to the grid that opened it, independent of chart selection.
  const [details, setDetails] = useState<{ row: number; columnIndex?: number } | null>(null);
  function name(i: number) { return rowLabel(i) || 'row ' + (i + 1); }
  function sortColumn(i: number) {
    const numeric = !!columns[i].numeric;
    if (sort?.column !== i) changeSort({ column: i, descending: numeric });
    else changeSort(sort.descending === numeric ? { column: i, descending: !numeric } : null);
  }
  const available = new Set(order.filter(canView));
  if (total != null && canView(total)) available.add(total);
  function line(i: number) {
    return (
      <tr key={i} data-selected={selected === i}>
        {renderCells(i, columnIndex => setDetails({ row: i, columnIndex }))}
        {available.size > 0 && <td className={styles.action}>
          {available.has(i) && <button className={styles.view} type="button" aria-haspopup="dialog"
            aria-label={'View row details for ' + name(i)} onClick={() => setDetails({ row: i })}>
            View<Icon name="chevron" size={13} />
          </button>}
        </td>}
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
        })}{available.size > 0 && <th className={styles.action} scope="col">Details</th>}</tr></thead>
        <tbody>{order.map(line)}</tbody>
        {total != null && <tfoot>{line(total)}</tfoot>}
      </table>
      {details && (details.row === total || order.includes(details.row)) && (details.columnIndex !== undefined || available.has(details.row)) && <Modal wide open onClose={() => setDetails(null)}
        title={details.columnIndex === undefined || !dataValue ? 'Row details' : columns[details.columnIndex].name + ' · ' + dataValue(details.row, details.columnIndex)}
        description={<span className="line-clamp-2 [overflow-wrap:anywhere]">{name(details.row)}</span>}>
        {renderDetails(details.row, details.columnIndex)}
      </Modal>}
    </div>
  );
}
