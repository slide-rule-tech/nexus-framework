import {
  pivotStatement,
  readPivotCells,
  StatementError,
  type PivotAggregation,
  type PivotAxis,
  type PivotGrain,
  type PivotOrder,
  type PivotStatement,
  type SlotValues,
} from '@nexus/query'
import {
  Card,
  Combobox,
  ExportButton,
  periodLabel,
  PivotGrid,
  Tabs,
  type FormatSpec,
  type PivotGridSort,
} from '@nexus/ui'
import { useMemo, useState, type ReactNode } from 'react'

import { useQuery } from '../hooks/hooks'
import { Inspector } from '../overlays/inspector'

/** A field the viewer can put on Rows or Columns. */
export type PivotDimension = {
  /** A result column of the statement. */
  key: string
  label: string
  /**
   * `date`: a date (or a timestamp, or a `YYYY-MM-DD…` string) grouped by day,
   * week or month over the page's `range`. Default: a category.
   */
  type?: 'date' | 'category'
  /** Default: by key for a date, largest total first for a category. */
  order?: PivotOrder
  /** Keep the top N keys and fold the rest into "Other". Categories only. */
  topN?: number
  /** `topN` when the field is on Columns, so a wide field stays readable. */
  columnsTopN?: number
  otherLabel?: string
  /** A key's label. Default: the key, or the period for a date. */
  formatKey?: (key: string) => ReactNode
}

/** A field the viewer can summarise under Values. */
export type PivotMeasureField = {
  /** A result column of the statement (unused with `ratio`). */
  key: string
  label: string
  /** How to show the value. Counts show as whole numbers. */
  format?: FormatSpec
  /** The summaries offered; the first is the default. Default: sum, avg, min, max, count. `['count_distinct']` suits an id. */
  aggregations?: ReadonlyArray<PivotAggregation>
  /** `sum(numerator) / sum(denominator)` at every level, with no summary picker. */
  ratio?: { numerator: string; denominator: string }
  /** A multiplier on the value (100 for a rate shown as 0–100). */
  scale?: number
}

export type PivotLayout = {
  /** A dimension's key. Default: the first dimension. */
  rows?: string
  /** A dimension's key, or null for none (the default). */
  columns?: string | null
  /** A measure's key. Default: the first measure. */
  measure?: string
  aggregation?: PivotAggregation
  grain?: PivotGrain
}

export type PivotValueArgs = {
  value: number
  measure: PivotMeasureField
  /** Null for a ratio. */
  aggregation: PivotAggregation | null
  isTotal: boolean
  /** Null on the Total row. */
  row: string | null
  /** Null in the Total column. */
  column: string | null
}

export type PivotProps = {
  /**
   * The page's statement: long rows, one per record, with a column for each
   * dimension and measure. The pivot wraps it (`pivotStatement`); its slots
   * stay slots, bound from `values`.
   */
  statement: string
  values?: SlotValues
  dimensions: ReadonlyArray<PivotDimension>
  measures: ReadonlyArray<PivotMeasureField>
  /** The layout to open with. */
  defaultLayout?: PivotLayout
  /** The grains offered when a date dimension is on an axis; the first is the default. Default: day, week, month. */
  grains?: ReadonlyArray<PivotGrain>
  /**
   * The page's date window, `YYYY-MM-DD`, both ends inclusive: the periods
   * of a date axis. Required for a date dimension. It does not filter the
   * rows: the statement must filter itself to the same window, with its own
   * slots (`where t.day between :from and :to`).
   */
  range?: { from: string; to: string }
  /** The last day of the date axis when it comes before `range.to` (today, so the axis stops there). */
  through?: string
  /** 1 = Monday (the default), 0 = Sunday. */
  weekStartsOn?: 0 | 1
  /** The label of a null key. Default "(none)". */
  nullLabel?: string
  title?: ReactNode
  description?: ReactNode
  /** Names the block for the app's inspector tabs (comments). */
  id?: string
  /** Shows an Export button that downloads the table as shown, as this CSV file. */
  exportFilename?: string
  /** Shown when there are no rows. */
  emptyMessage?: ReactNode
  /** Draw a value yourself. Default: the measure's `format`. */
  renderValue?: (args: PivotValueArgs) => ReactNode
  /** More controls in the header, before Export. */
  action?: ReactNode
  /** The table's height cap. Default `28rem`. */
  maxHeight?: string
  className?: string
}

const DEFAULT_AGGREGATIONS: ReadonlyArray<PivotAggregation> = ['sum', 'avg', 'min', 'max', 'count']
const DEFAULT_GRAINS: ReadonlyArray<PivotGrain> = ['day', 'week', 'month']

/** Spreadsheet names, as the header reads them ("SUM of Amount"). */
const AGGREGATION_LABELS: Record<PivotAggregation, string> = {
  sum: 'SUM',
  count: 'COUNT',
  count_distinct: 'COUNTUNIQUE',
  avg: 'AVERAGE',
  min: 'MIN',
  max: 'MAX',
}

const GRAIN_LABELS: Record<PivotGrain, string> = { day: 'Day', week: 'Week', month: 'Month' }

const NONE = '__none'

/**
 * A spreadsheet-style pivot of a statement. The viewer picks Rows, Columns
 * (or none), Values (a summary of a field: SUM of Amount, COUNTUNIQUE of
 * Orders) and, for a date field, the grain. Each pick builds a new statement
 * (`pivotStatement`) that the warehouse sums, totals, orders and folds; the
 * table only places the cells.
 */
export function Pivot({
  statement,
  values = {},
  dimensions,
  measures,
  defaultLayout,
  grains = DEFAULT_GRAINS,
  range,
  through,
  weekStartsOn = 1,
  nullLabel,
  title,
  description,
  id,
  exportFilename,
  emptyMessage = 'Nothing to show.',
  renderValue,
  action,
  maxHeight,
  className,
}: PivotProps) {
  const [layout, setLayout] = useState<PivotLayout>(() => ({ columns: null, ...defaultLayout }))
  const [sort, setSort] = useState<PivotGridSort | null>(null)

  // --- the layout, resolved against the field lists ---------------------------
  const byKey = new Map(dimensions.map((d) => [d.key, d]))
  const rowDim = (layout.rows !== undefined ? byKey.get(layout.rows) : undefined) ?? dimensions[0]
  const colCandidate = layout.columns ? byKey.get(layout.columns) : undefined
  const colDim =
    colCandidate && colCandidate.key !== rowDim?.key && !(colCandidate.type === 'date' && rowDim?.type === 'date')
      ? colCandidate
      : null
  const measure = measures.find((m) => m.key === layout.measure) ?? measures[0]
  const allowed = measure?.ratio ? [] : (measure?.aggregations ?? DEFAULT_AGGREGATIONS)
  const aggregation: PivotAggregation | null = measure?.ratio
    ? null
    : layout.aggregation && allowed.includes(layout.aggregation)
      ? layout.aggregation
      : (allowed[0] ?? 'sum')
  const grain = layout.grain && grains.includes(layout.grain) ? layout.grain : (grains[0] ?? 'day')
  const hasDateAxis = rowDim?.type === 'date' || colDim?.type === 'date'
  const valueLabel = measure ? (aggregation ? `${AGGREGATION_LABELS[aggregation]} of ${measure.label}` : measure.label) : ''

  // --- the statement ------------------------------------------------------------
  const valuesKey = JSON.stringify(values)
  const built = useMemo<{ pivot: PivotStatement | null; error: string | null }>(() => {
    try {
      if (!rowDim) throw new StatementError('There is no field to put on rows.')
      if (!measure) throw new StatementError('There is no value field.')
      if (hasDateAxis && !range) throw new StatementError('A date field needs the page\'s date range (`range`).')
      const rows = axis(rowDim, 'rows')
      if (sort) {
        rows.order =
          sort.column === null || !colDim
            ? { by: 'total', direction: sort.direction }
            : { by: 'column', column: sort.column, direction: sort.direction }
      }
      return {
        pivot: pivotStatement(statement, values, {
          rows,
          columns: colDim ? axis(colDim, 'columns') : null,
          measure: {
            column: measure.ratio ? undefined : measure.key,
            aggregation: aggregation ?? undefined,
            ratio: measure.ratio,
            scale: measure.scale,
          },
          dates: hasDateAxis && range ? { from: range.from, to: range.to, grain, through, weekStartsOn } : null,
          nullLabel,
        }),
        error: null,
      }
    } catch (error) {
      if (error instanceof StatementError) return { pivot: null, error: error.message }
      throw error
    }
    // Fields are usually written inline: compare them by content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    statement,
    valuesKey,
    JSON.stringify({ rowDim, colDim, measure, sort }),
    aggregation,
    grain,
    range?.from,
    range?.to,
    through,
    weekStartsOn,
    nullLabel,
  ])

  const result = useQuery(built.pivot?.statement ?? '', built.pivot?.values, {
    enabled: built.pivot !== null,
    label: 'Pivot',
  })
  const grid = useMemo(() => readPivotCells(result.rows), [result.rows])

  // --- display ------------------------------------------------------------------
  const keyLabel = (dim: PivotDimension, key: string): ReactNode =>
    dim.formatKey ? dim.formatKey(key) : dim.type === 'date' ? periodLabel(key, grain) : key
  const keyText = (dim: PivotDimension, key: string): string => {
    const label = keyLabel(dim, key)
    return typeof label === 'string' || typeof label === 'number' ? String(label) : key
  }
  const isCount = aggregation === 'count' || aggregation === 'count_distinct'
  const format: FormatSpec = isCount ? 'integer' : (measure?.format ?? 'number')

  // --- the editor: Rows / Columns / Values, as in a spreadsheet pivot ------------
  const update = (changes: PivotLayout) => setLayout((prev) => ({ ...prev, ...changes }))
  const setRows = (key: string) => {
    const next = byKey.get(key)
    const changes: PivotLayout = { rows: key }
    // Moving the column field to rows swaps the two, as a spreadsheet does.
    if (colDim && key === colDim.key) changes.columns = rowDim?.key ?? null
    else if (next?.type === 'date' && colDim?.type === 'date') changes.columns = null
    update(changes)
    setSort(null)
  }
  const setColumns = (key: string) => {
    if (key === NONE) {
      update({ columns: null })
      setSort(null)
      return
    }
    const next = byKey.get(key)
    const changes: PivotLayout = { columns: key }
    if (rowDim && key === rowDim.key) {
      // The rows field can't also be the column field: swap them.
      const other =
        colDim?.key ??
        dimensions.find((d) => d.key !== key && d.type !== next?.type)?.key ??
        dimensions.find((d) => d.key !== key)?.key
      if (other) changes.rows = other
      else changes.columns = null
    }
    update(changes)
    setSort(null)
  }
  const setMeasure = (key: string) => {
    const field = measures.find((m) => m.key === key)
    const next = field?.ratio ? [] : (field?.aggregations ?? DEFAULT_AGGREGATIONS)
    update({ measure: key, aggregation: aggregation && next.includes(aggregation) ? aggregation : undefined })
  }

  const picker = 'h-8 w-auto min-w-32'
  const editor = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b pb-3">
      <Field label="Rows">
        <Combobox
          value={rowDim?.key ?? null}
          options={dimensions.map((d) => ({ value: d.key, label: d.label }))}
          onValueChange={setRows}
          className={picker}
        />
      </Field>
      <Field label="Columns">
        <Combobox
          value={colDim?.key ?? NONE}
          options={[
            { value: NONE, label: 'None' },
            ...dimensions
              .filter((d) => !(d.type === 'date' && rowDim?.type === 'date' && d.key !== rowDim.key))
              .map((d) => ({ value: d.key, label: d.label })),
          ]}
          onValueChange={setColumns}
          className={picker}
        />
      </Field>
      <Field label="Values">
        {allowed.length > 1 && aggregation ? (
          <Combobox
            value={aggregation}
            options={allowed.map((a) => ({ value: a, label: AGGREGATION_LABELS[a] }))}
            onValueChange={(a) => update({ aggregation: a as PivotAggregation })}
            className="h-8 w-auto min-w-24"
          />
        ) : aggregation ? (
          <span className="text-sm">{AGGREGATION_LABELS[aggregation]}</span>
        ) : null}
        {aggregation && <span className="text-muted-foreground text-xs">of</span>}
        <Combobox
          value={measure?.key ?? null}
          options={measures.map((m) => ({ value: m.key, label: m.label }))}
          onValueChange={setMeasure}
          className={picker}
        />
      </Field>
      {hasDateAxis && grains.length > 1 && (
        <Tabs
          tabs={grains.map((g) => ({ key: g, label: GRAIN_LABELS[g] }))}
          value={grain}
          onValueChange={(g) => update({ grain: g as PivotGrain })}
        />
      )}
    </div>
  )

  // --- CSV: the table as shown -----------------------------------------------------
  const exportCsv = async () => {
    if (!rowDim) return
    const header = [
      rowDim.label,
      ...(colDim ? grid.columnKeys.map((c) => keyText(colDim, c)) : []),
      colDim ? 'Total' : valueLabel,
    ]
    const line = (label: string, byColumn: (c: string) => number | null | undefined, total: number | null | undefined) => [
      label,
      ...(colDim ? grid.columnKeys.map((c) => byColumn(c)) : []),
      total,
    ]
    const lines = grid.rowKeys.map((r) =>
      line(keyText(rowDim, r), (c) => grid.cells.get(r)?.get(c), grid.rowTotals.get(r)),
    )
    lines.push(line('Total', (c) => grid.columnTotals.get(c), grid.grandTotal))
    download(exportFilename ?? 'pivot.csv', [header, ...lines].map(csvLine).join('\n'))
  }

  return (
    <Card
      className={className}
      title={title}
      description={description}
      action={
        <>
          {action}
          {exportFilename && <ExportButton onExport={exportCsv} title="Download the table as shown, as CSV" />}
          <Inspector id={id} queries={[result.inspect]} />
        </>
      }
    >
      <div data-block="pivot" className="space-y-3">
        {editor}
        <PivotGrid
          data={grid}
          rowLabel={rowDim?.label}
          columnLabel={colDim?.label}
          valueLabel={valueLabel}
          formatRowKey={rowDim ? (key) => keyLabel(rowDim, key) : undefined}
          formatColumnKey={colDim ? (key) => keyLabel(colDim, key) : undefined}
          format={format}
          renderValue={
            renderValue && measure
              ? (value, cell) => renderValue({ value, measure, aggregation, isTotal: cell.isTotal, row: cell.row, column: cell.column })
              : undefined
          }
          sort={sort}
          onSortChange={setSort}
          loading={result.loading}
          fetching={result.fetching}
          error={built.error ?? result.error}
          empty={emptyMessage}
          maxHeight={maxHeight}
        />
      </div>
    </Card>
  )
}

function axis(dimension: PivotDimension, side: 'rows' | 'columns'): PivotAxis {
  const isDate = dimension.type === 'date'
  return {
    column: dimension.key,
    type: dimension.type,
    order: dimension.order ?? (isDate ? { by: 'key' } : { by: 'total', direction: 'desc' }),
    topN: isDate ? undefined : side === 'columns' ? (dimension.columnsTopN ?? dimension.topN) : dimension.topN,
    otherLabel: dimension.otherLabel,
  }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-muted-foreground text-xs font-medium">{label}</span>
      {children}
    </div>
  )
}

function csvLine(cells: ReadonlyArray<unknown>): string {
  return cells
    .map((value) => {
      if (value === null || value === undefined) return ''
      const text = String(value)
      return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    })
    .join(',')
}

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}
