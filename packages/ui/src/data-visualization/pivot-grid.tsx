import { format as formatDate } from 'date-fns'
import { ArrowDown, ArrowUp } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '../cn'
import { formatValue, type FormatSpec } from '../format'

/**
 * The cells of a pivot, placed: `readPivotCells` in `@nexus/query` returns
 * this shape. `columnKeys` is empty when there is no column axis; then only
 * the Total column shows.
 */
export type PivotGridData = {
  rowKeys: ReadonlyArray<string>
  columnKeys: ReadonlyArray<string>
  /** `cells.get(rowKey)?.get(columnKey)` */
  cells: ReadonlyMap<string, ReadonlyMap<string, number | null>>
  /** The Total column, by row key. */
  rowTotals: ReadonlyMap<string, number | null>
  /** The Total row, by column key. */
  columnTotals: ReadonlyMap<string, number | null>
  grandTotal: number | null
}

/** Where a value sits: `row` is null on the Total row, `column` null in the Total column. */
export type PivotGridCell = { row: string | null; column: string | null; isTotal: boolean }

/** Rows ordered by one column's values; `column` null is the Total column. */
export type PivotGridSort = { column: string | null; direction: 'asc' | 'desc' }

export type PivotGridProps = {
  data: PivotGridData
  /** The row field's name, over the row keys. */
  rowLabel: ReactNode
  /** The column field's name, over the column keys. */
  columnLabel?: ReactNode
  /** What the cells hold ("SUM of Amount"): the corner, or the one column's header when there is no column axis. */
  valueLabel?: ReactNode
  formatRowKey?: (key: string) => ReactNode
  formatColumnKey?: (key: string) => ReactNode
  /** How to show a value. Ignored when `renderValue` is given. Default `number`. */
  format?: FormatSpec
  /** Draw a value yourself. An empty cell shows a dash and is not passed here. */
  renderValue?: (value: number, cell: PivotGridCell) => ReactNode
  /** The current order of the rows, drawn as an arrow in its header. */
  sort?: PivotGridSort | null
  /** A header click: descending, then ascending, then off. Omitted: headers don't sort. */
  onSortChange?: (sort: PivotGridSort | null) => void
  /** Default "Total". */
  totalLabel?: string
  loading?: boolean
  /** A re-run is in flight: the cells dim. */
  fetching?: boolean
  error?: string | null
  /** Shown when there are no rows. */
  empty?: ReactNode
  /** The scroll area's height cap (the header and the Total row stick). Default `28rem`. */
  maxHeight?: string
  className?: string
}

/**
 * A pivot table: row keys down the side, column keys across the top, a
 * Total column on the right and a Total row at the foot. It draws the cells
 * it is given; `Pivot` in `@nexus/react` feeds it.
 */
export function PivotGrid({
  data,
  rowLabel,
  columnLabel,
  valueLabel,
  formatRowKey = (key) => key,
  formatColumnKey = (key) => key,
  format = 'number',
  renderValue,
  sort = null,
  onSortChange,
  totalLabel = 'Total',
  loading = false,
  fetching = false,
  error = null,
  empty = 'Nothing to show.',
  maxHeight = '28rem',
  className,
}: PivotGridProps) {
  const hasColumns = data.columnKeys.length > 0

  if (error) {
    return (
      <div data-block="pivot-grid" role="alert" className={cn('text-destructive text-sm', className)}>
        {error}
      </div>
    )
  }
  if (loading && data.rowKeys.length === 0) {
    return <div data-block="pivot-grid" aria-busy="true" className={cn('bg-muted h-40 animate-pulse rounded-md', className)} />
  }
  if (data.rowKeys.length === 0) {
    return (
      <div data-block="pivot-grid" className={cn('text-muted-foreground p-6 text-center text-sm', className)}>
        {empty}
      </div>
    )
  }

  const show = (value: number | null | undefined, cell: PivotGridCell): ReactNode => {
    if (value === null || value === undefined) return <span className="text-muted-foreground">—</span>
    return renderValue ? renderValue(value, cell) : formatValue({ value, format })
  }

  const header = (column: string | null, label: ReactNode, hint: string) => {
    if (!onSortChange) return label
    const active = sort !== null && sort.column === column
    const next: PivotGridSort | null = !active
      ? { column, direction: 'desc' }
      : sort.direction === 'desc'
        ? { column, direction: 'asc' }
        : null
    return (
      <button
        type="button"
        title={hint}
        onClick={() => onSortChange(next)}
        className="hover:text-foreground inline-flex flex-row-reverse items-center gap-1"
      >
        {label}
        {active && sort.direction === 'asc' ? (
          <ArrowUp className="size-3" />
        ) : active ? (
          <ArrowDown className="size-3" />
        ) : null}
      </button>
    )
  }

  const th = 'text-muted-foreground px-3 py-2 text-right font-medium whitespace-nowrap'
  const td = 'px-3 py-1.5 text-right tabular-nums whitespace-nowrap'
  const stickyLeft = 'bg-card sticky left-0'
  const stickyRight = 'bg-card sticky right-0'

  return (
    <div
      data-block="pivot-grid"
      className={cn('relative w-full overflow-auto', fetching && 'opacity-60', className)}
      style={{ maxHeight }}
    >
      <table className="w-full border-collapse text-sm">
        <thead className="bg-card sticky top-0 z-10">
          {hasColumns && (valueLabel != null || columnLabel != null) && (
            <tr className="text-muted-foreground text-left">
              <th scope="col" className={cn(stickyLeft, 'z-10 pt-2 pr-4 font-medium italic')}>
                {valueLabel}
              </th>
              <th scope="colgroup" colSpan={data.columnKeys.length + 1} className="px-3 pt-2 font-medium italic">
                {columnLabel}
              </th>
            </tr>
          )}
          <tr className="border-b">
            <th scope="col" className={cn(stickyLeft, 'text-muted-foreground z-10 py-2 pr-4 text-left font-medium')}>
              {rowLabel}
            </th>
            {data.columnKeys.map((column) => (
              <th key={column} scope="col" className={th}>
                {header(column, formatColumnKey(column), 'Order the rows by this column')}
              </th>
            ))}
            <th scope="col" className={cn(th, stickyRight)}>
              {header(null, hasColumns ? totalLabel : (valueLabel ?? totalLabel), 'Order the rows by the total')}
            </th>
          </tr>
        </thead>
        <tbody>
          {data.rowKeys.map((row) => (
            <tr key={row} className="hover:bg-muted/50 border-b">
              <th scope="row" className={cn(stickyLeft, 'py-1.5 pr-4 text-left font-normal whitespace-nowrap')}>
                {formatRowKey(row)}
              </th>
              {data.columnKeys.map((column) => (
                <td key={column} className={td}>
                  {show(data.cells.get(row)?.get(column), { row, column, isTotal: false })}
                </td>
              ))}
              <td className={cn(td, stickyRight, 'font-medium')}>
                {show(data.rowTotals.get(row), { row, column: null, isTotal: true })}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-card sticky bottom-0">
          <tr className="border-t">
            <th scope="row" className={cn(stickyLeft, 'py-2 pr-4 text-left font-medium')}>
              {totalLabel}
            </th>
            {data.columnKeys.map((column) => (
              <td key={column} className={cn(td, 'py-2 font-medium')}>
                {show(data.columnTotals.get(column), { row: null, column, isTotal: true })}
              </td>
            ))}
            <td className={cn(td, stickyRight, 'py-2 font-medium')}>
              {show(data.grandTotal, { row: null, column: null, isTotal: true })}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  )
}

/**
 * A date axis's key (`YYYY-MM-DD`, the period's first day) as a label for
 * its grain: "Mar 2026", "Wk Mar 2", "Mon Mar 2".
 */
export function periodLabel(key: string, grain: 'day' | 'week' | 'month'): string {
  const [y, m, d] = key.split('-').map(Number)
  if (!y || !m || !d) return key
  const date = new Date(y, m - 1, d)
  if (grain === 'month') return formatDate(date, 'MMM yyyy')
  if (grain === 'week') return `Wk ${formatDate(date, 'MMM d')}`
  return formatDate(date, 'EEE MMM d')
}
