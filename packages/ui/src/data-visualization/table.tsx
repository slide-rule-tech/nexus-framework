import { ArrowDown, ArrowUp } from 'lucide-react'
import type { MouseEvent, ReactNode } from 'react'

import { cn } from '../cn'
import { formatValue, isTemporalFormat, type FormatSpec } from '../format'

export type TableRow = Record<string, unknown>

export type Column<R extends TableRow = TableRow> = {
  /** The result column this shows. */
  key: string
  label: ReactNode
  /** How to show the raw value. Ignored when `render` is given. */
  format?: FormatSpec
  /** Draw the cell yourself: any React. */
  render?: (row: R, value: unknown) => ReactNode
  /** Default: right for a numeric `format`, else left. */
  align?: 'left' | 'right'
  /** Default true. */
  sortable?: boolean
  /** Classes for this column's cells. */
  className?: string
  /** What the column means, shown when the header is hovered. */
  help?: string
}

export type TableSort = { column: string; direction: 'asc' | 'desc' }

export type TableProps<R extends TableRow = TableRow> = {
  columns: ReadonlyArray<Column<R>>
  rows: ReadonlyArray<R>
  /** The column whose value tells rows apart. */
  rowKey: string
  /** The current sort, drawn as an arrow in its header. */
  sorts?: ReadonlyArray<TableSort>
  /** A header click: descending first, then ascending. Omitted: headers don't sort. */
  onSortChange?: (sorts: Array<TableSort>) => void
  /** A click on a row, outside any control in it. */
  onRowClick?: (row: R) => void
  loading?: boolean
  /** A re-run is in flight: the rows dim. */
  fetching?: boolean
  error?: string | null
  empty?: ReactNode
  className?: string
}

/** Rows and columns. It draws what it is given; `DataTable` in `@nexus/react` feeds it. */
export function Table<R extends TableRow>({
  columns,
  rows,
  rowKey,
  sorts = [],
  onSortChange,
  onRowClick,
  loading = false,
  fetching = false,
  error = null,
  empty = 'No rows.',
  className,
}: TableProps<R>) {
  const sortOf = (key: string) => sorts.find((s) => s.column === key)
  const toggle = (key: string) => {
    if (!onSortChange) return
    const current = sortOf(key)
    onSortChange([{ column: key, direction: current?.direction === 'desc' ? 'asc' : 'desc' }])
  }
  const clickRow = (row: R) => (event: MouseEvent<HTMLTableRowElement>) => {
    if (!onRowClick) return
    const target = event.target as HTMLElement
    // Events from a portal (an open picker's list) bubble here too.
    if (!event.currentTarget.contains(target)) return
    if (target.closest('input, textarea, select, button, a, [role="combobox"], [data-row-click="ignore"]')) return
    onRowClick(row)
  }

  return (
    <div data-block="table" className={cn('relative w-full overflow-x-auto', className)}>
      <table className={cn('w-full caption-bottom text-sm', fetching && !loading && 'opacity-60')}>
        <thead className="[&_tr]:border-b">
          <tr>
            {columns.map((column) => {
              const sort = sortOf(column.key)
              const sortable = Boolean(onSortChange) && column.sortable !== false
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={sort ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}
                  title={column.help}
                  className={cn(
                    'text-muted-foreground h-10 px-2 align-middle font-medium whitespace-nowrap',
                    column.help && 'cursor-help underline decoration-dotted underline-offset-4',
                    alignOf(column) === 'right' ? 'text-right' : 'text-left',
                  )}
                >
                  {sortable ? (
                    <button
                      type="button"
                      onClick={() => toggle(column.key)}
                      className={cn(
                        'hover:text-foreground inline-flex items-center gap-1',
                        alignOf(column) === 'right' && 'flex-row-reverse',
                      )}
                    >
                      {column.label}
                      {sort?.direction === 'asc' ? (
                        <ArrowUp className="size-3" />
                      ) : sort?.direction === 'desc' ? (
                        <ArrowDown className="size-3" />
                      ) : null}
                    </button>
                  ) : (
                    column.label
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {error ? (
            <tr>
              <td colSpan={columns.length} role="alert" className="text-destructive p-4 text-sm">
                {error}
              </td>
            </tr>
          ) : loading && rows.length === 0 ? (
            Array.from({ length: 5 }, (_, i) => (
              <tr key={i} aria-busy="true" className="border-b">
                {columns.map((column) => (
                  <td key={column.key} className="p-2">
                    <div className="bg-muted h-4 w-full max-w-32 animate-pulse rounded" />
                  </td>
                ))}
              </tr>
            ))
          ) : rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="text-muted-foreground p-6 text-center text-sm">
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row, i) => (
              <tr
                key={String(row[rowKey] ?? i)}
                onClick={onRowClick ? clickRow(row) : undefined}
                className={cn('hover:bg-muted/50 border-b transition-colors', onRowClick && 'cursor-pointer')}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      'p-2 align-middle',
                      column.format && !column.render && 'whitespace-nowrap',
                      alignOf(column) === 'right' && 'text-right tabular-nums',
                      column.className,
                    )}
                  >
                    {cell(column, row)}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

const NUMERIC = new Set(['number', 'int', 'integer', 'currency', 'percent', 'proportion', 'compact'])

function alignOf(column: Column<never>): 'left' | 'right' {
  if (column.align) return column.align
  if (!column.format) return 'left'
  const type = typeof column.format === 'string' ? column.format : column.format.type
  return NUMERIC.has(type) ? 'right' : 'left'
}

function cell<R extends TableRow>(column: Column<R>, row: R): ReactNode {
  const value = row[column.key]
  if (column.render) return column.render(row, value)
  if (value === null || value === undefined || value === '') return null
  if (column.format && (typeof value === 'number' || typeof value === 'string')) {
    if (typeof value === 'string' && !isTemporalFormat(column.format) && Number.isNaN(Number(value))) return value
    return formatValue({ value, format: column.format })
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
