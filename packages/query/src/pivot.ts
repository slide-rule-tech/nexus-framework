/**
 * Pivot statements: a page's statement wrapped so the warehouse returns a
 * pivot table, one row per cell, already summed, totalled, ordered and
 * folded to the top N. The browser only places the cells (`readPivotCells`).
 *
 * The page's statement returns long rows: one row per record (or pre-summed,
 * when every value is a sum), with a column for each field the pivot can put
 * on rows or columns and a column for each value it can summarise:
 *
 *   select o.ordered_on, o.region, o.product, o.amount, o.order_id
 *   from orders as o
 *   where o.ordered_on between :from and :to
 *
 * `pivotStatement` wraps it as plain text, so its own slots and optional
 * clauses go through `prepare` unchanged. What the pivot adds travels as
 * generated `nexus_pivot_*` slots: the labels, the list orders and the date
 * axis's periods are bound, never written into the SQL. Column names are
 * checked identifiers, quoted unless plain; top-N and scale are checked
 * numbers. Postgres SQL (`grouping sets`, `collate "C"`, `unnest`).
 *
 * The result, one row per cell:
 *
 *   row_key, row_order, col_key, col_order,
 *   is_total_row,   -- 1 on the Total row at the foot (summed over rows)
 *   is_total_col,   -- 1 in the Total column on the right (summed over columns)
 *   value
 *
 * A date axis is bucketed into a spine of periods (day, week or month)
 * built here from the window the page passes, so a period with no rows still
 * gets its column. The page's statement must itself filter to that window
 * with its own slots: the spine places rows, it does not filter the source.
 */

import { StatementError, type SlotValue, type SlotValues } from './statement'
import { baseOf, qualifiedColumn } from './table'

export type PivotGrain = 'day' | 'week' | 'month'

/** How a value is summarised, as in a spreadsheet pivot's "Summarize by". */
export type PivotAggregation = 'sum' | 'count' | 'count_distinct' | 'avg' | 'min' | 'max'

export const PIVOT_AGGREGATIONS: ReadonlyArray<PivotAggregation> = ['sum', 'count', 'count_distinct', 'avg', 'min', 'max']

/**
 * How an axis is ordered.
 * - `key`: by the key itself (byte order).
 * - `total`: by the axis's own total (the Total column for rows, the Total
 *   row for columns); `absolute` orders by size, whichever its sign.
 * - `column` (rows only): by the values in one column, named by its key.
 * - `list`: the named keys first, in that order, then the rest by key.
 * Folded keys ("Other") always come last.
 */
export type PivotOrder =
  | { by: 'key'; direction?: 'asc' | 'desc' }
  | { by: 'total'; direction?: 'asc' | 'desc'; absolute?: boolean }
  | { by: 'column'; column: string; direction?: 'asc' | 'desc' }
  | { by: 'list'; values: ReadonlyArray<string> }

export type PivotAxis = {
  /** A result column of the page's statement. */
  column: string
  /**
   * `date`: the column is a date (or a timestamp, or a `YYYY-MM-DD…`
   * string), bucketed into the period spine; its first ten characters as
   * text are the day. Anything else is a category. At most one axis is a date.
   */
  type?: 'date' | 'category'
  /** Default: by key. */
  order?: PivotOrder
  /** Keep the first N keys by the axis's order (by total for `key`/`list`); fold the rest. Categories only. */
  topN?: number
  /** The folded keys' label. Default "Other". */
  otherLabel?: string
}

export type PivotMeasure = {
  /** The value column. Ignored with `ratio`. */
  column?: string
  /** Default `sum`. Every level, cells and totals, aggregates the source rows. */
  aggregation?: PivotAggregation
  /** `sum(numerator) / sum(denominator)` at every level: never an average of ratios. */
  ratio?: { numerator: string; denominator: string }
  /** A multiplier on the value (100 for a rate shown as 0–100). */
  scale?: number
}

/** The window of a date axis. Dates are `YYYY-MM-DD`, both ends inclusive. */
export type PivotDates = {
  from: string
  to: string
  grain: PivotGrain
  /** The last day to show, when it is before `to` (today, so a window that runs on stops there). */
  through?: string
  /** 1 = Monday (the default), 0 = Sunday. */
  weekStartsOn?: 0 | 1
}

export type PivotSpec = {
  rows: PivotAxis
  /** Omitted or null: one column, each row's total, plus the grand total. */
  columns?: PivotAxis | null
  measure: PivotMeasure
  /** Required when an axis is a date. */
  dates?: PivotDates | null
  /** The label of a null key. Default "(none)". */
  nullLabel?: string
}

export type PivotStatement = {
  statement: string
  /** The page's own values plus the generated slots' values. */
  values: SlotValues
}

/** One period of the date axis: `key` is its bucket start, `[start, end)` its days inside the window. */
export type PivotPeriod = { key: string; start: string; end: string }

const SOURCE = 'nexus_source'
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_PERIODS = 2000

// ---------------------------------------------------------------------------
// The period spine: calendar arithmetic on `YYYY-MM-DD` (UTC midnights, so
// pure dates with no daylight saving).
// ---------------------------------------------------------------------------

function assertDate(value: string, role: string) {
  if (typeof value !== 'string' || !ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new StatementError(`The pivot's ${role} "${String(value)}" is not a YYYY-MM-DD date`)
  }
}

function utc(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

function addDays(date: string, days: number): string {
  return new Date(utc(date).getTime() + days * DAY_MS).toISOString().slice(0, 10)
}

/** The start of the bucket a date falls in: the day, the week's first day, or the 1st of the month. */
export function bucketStart(date: string, grain: PivotGrain, weekStartsOn: 0 | 1 = 1): string {
  if (grain === 'day') return date
  if (grain === 'month') return `${date.slice(0, 7)}-01`
  const dow = utc(date).getUTCDay()
  return addDays(date, -((dow - weekStartsOn + 7) % 7))
}

function nextBucket(start: string, grain: PivotGrain): string {
  if (grain === 'day') return addDays(start, 1)
  if (grain === 'week') return addDays(start, 7)
  const d = utc(start)
  d.setUTCMonth(d.getUTCMonth() + 1)
  return d.toISOString().slice(0, 10)
}

/**
 * The periods of a date axis over `from` … `to` (inclusive), stopping after
 * `through` when it comes first. The first and last periods are clipped to
 * the window; each keeps its bucket start as its key.
 */
export function periodSpine({ from, to, grain, through, weekStartsOn = 1 }: PivotDates): Array<PivotPeriod> {
  assertDate(from, 'first day')
  assertDate(to, 'last day')
  if (through !== undefined) assertDate(through, '"through" day')
  if (grain !== 'day' && grain !== 'week' && grain !== 'month') {
    throw new StatementError(`Unknown pivot grain ${String(grain)}`)
  }
  const last = through !== undefined && through < to ? through : to
  // A window that has not started by `through` has no periods yet.
  if (last < from) return []
  const end = addDays(last, 1)
  const periods: Array<PivotPeriod> = []
  let key = bucketStart(from, grain, weekStartsOn)
  while (key < end) {
    const next = nextBucket(key, grain)
    periods.push({ key, start: key > from ? key : from, end: next < end ? next : end })
    key = next
    if (periods.length > MAX_PERIODS) {
      throw new StatementError(`The pivot's date axis has more than ${MAX_PERIODS.toLocaleString('en-US')} periods`)
    }
  }
  return periods
}

// ---------------------------------------------------------------------------
// The statement
// ---------------------------------------------------------------------------

/**
 * Wrap `statement` as a pivot. Throws `StatementError` on a bad column name,
 * a date axis without `dates`, two date axes, a top N on a date axis, or a
 * reserved slot in the page's statement.
 */
export function pivotStatement(statement: string, values: SlotValues, spec: PivotSpec): PivotStatement {
  const base = baseOf(statement)
  const { rows, measure } = spec
  const columns = spec.columns ?? null
  const col = (name: string) => qualifiedColumn(SOURCE, name)
  const generated: Record<string, SlotValue> = {}

  const aggregation = measure.aggregation ?? 'sum'
  if (!PIVOT_AGGREGATIONS.includes(aggregation)) {
    throw new StatementError(`Unknown pivot aggregation ${String(aggregation)}`)
  }
  const isRatio = Boolean(measure.ratio)
  const measureSelect = measure.ratio
    ? `${col(measure.ratio.numerator)} as m_num, ${col(measure.ratio.denominator)} as m_den`
    : `${col(measure.column ?? '')} as m_num`
  const scale = measure.scale ?? 1
  if (typeof scale !== 'number' || !Number.isFinite(scale)) {
    throw new StatementError('The pivot measure\'s scale must be a finite number')
  }

  if (rows.type === 'date' && columns?.type === 'date') {
    throw new StatementError('Only one pivot axis can be a date')
  }
  for (const axis of columns ? [rows, columns] : [rows]) {
    if (axis.topN != null) {
      if (!Number.isInteger(axis.topN) || axis.topN < 1) throw new StatementError('A pivot top N must be a whole number ≥ 1')
      if (axis.type === 'date') throw new StatementError('A date axis cannot fold into Other')
    }
  }
  if (!columns && rows.order?.by === 'column') {
    throw new StatementError('Rows can be ordered by a column only when there is a column axis')
  }
  if (columns?.order?.by === 'column') throw new StatementError('Only rows can be ordered by a column')

  const dateAxis: 'row' | 'col' | null = rows.type === 'date' ? 'row' : columns?.type === 'date' ? 'col' : null
  if (dateAxis && !spec.dates) throw new StatementError('A date axis needs the window of dates')

  const categoryKey = (name: string) => {
    generated.nexus_pivot_null = spec.nullLabel ?? '(none)'
    return `coalesce(cast(${col(name)} as text), :nexus_pivot_null)`
  }
  const dayOf = (name: string) => `substr(cast(${col(name)} as text), 1, 10) collate "C"`

  // --- base: one row per source row, keys as text --------------------------
  const rowKey = dateAxis === 'row' ? 'spine.period' : categoryKey(rows.column)
  // No column axis: a null column key, so only the Total column is left.
  const colKey = dateAxis === 'col' ? 'spine.period' : columns ? categoryKey(columns.column) : 'cast(null as text)'
  let from = SOURCE
  if (dateAxis) {
    const day = dayOf(dateAxis === 'row' ? rows.column : columns!.column)
    from += `\n  join spine on ${day} >= spine.period_start and ${day} < spine.period_end`
  }
  const baseParts = [`select 0 as is_spine, ${rowKey} as row_key, ${colKey} as col_key, ${measureSelect}\n  from ${from}`]
  if (dateAxis) {
    // Every period gets its total even with no rows, so an empty one still shows.
    const nulls = isRatio ? 'null as m_num, null as m_den' : 'null as m_num'
    baseParts.push(
      dateAxis === 'row'
        ? `select 1 as is_spine, spine.period as row_key, cast(null as text) as col_key, ${nulls}\n  from spine`
        : `select 1 as is_spine, cast(null as text) as row_key, spine.period as col_key, ${nulls}\n  from spine`,
    )
  }

  // --- top N: fold the rest into Other ---------------------------------------
  // The volume keys are ranked by: the sum for a sum, the denominator for a
  // ratio, the row count otherwise.
  const rankAggregate = isRatio ? 'sum(m_den)' : aggregation === 'sum' ? 'sum(m_num)' : 'count(*)'
  const foldCtes: Array<string> = []
  const foldJoins: Array<string> = []
  const otherSlot = (side: 'rows' | 'columns') => `nexus_pivot_${side}_other`
  const folded = (axis: PivotAxis, side: 'rows' | 'columns') => {
    const key = side === 'rows' ? 'row_key' : 'col_key'
    if (axis.topN == null) return `base.${key}`
    const rank = side === 'rows' ? 'row_rank' : 'col_rank'
    const order = axis.order?.by === 'total' ? axis.order : null
    const volume = order?.absolute ? `abs(${rankAggregate})` : rankAggregate
    foldCtes.push(`${rank} as (
  select ${key} as rank_key,
    row_number() over (order by ${volume} ${order?.direction === 'asc' ? 'asc' : 'desc'} nulls last, ${key} collate "C") as rn
  from base
  where is_spine = 0
  group by ${key}
)`)
    foldJoins.push(`\n  left join ${rank} on ${rank}.rank_key = base.${key}`)
    generated[otherSlot(side)] = axis.otherLabel ?? 'Other'
    return `case when base.${key} is null then null when ${rank}.rn <= ${axis.topN} then base.${key} else :${otherSlot(side)} end`
  }
  const foldedRow = folded(rows, 'rows')
  const foldedCol = columns ? folded(columns, 'columns') : 'base.col_key'

  // --- the value at every level ----------------------------------------------
  const raw = isRatio
    ? 'sum(m_num) * 1.0 / nullif(sum(m_den), 0)'
    : aggregation === 'count_distinct'
      ? 'count(distinct m_num)'
      : `${aggregation}(m_num)`
  const value = scale === 1 ? raw : `(${raw}) * ${scale}`

  // --- order ---------------------------------------------------------------------
  const orderOf = (axis: PivotAxis, side: 'rows' | 'columns'): { from: string; orderBy: string } => {
    const key = side === 'rows' ? 'row_key' : 'col_key'
    const totals = side === 'rows' ? 'g_row = 0 and g_col = 1' : 'g_row = 1 and g_col = 0'
    const order = axis.order ?? { by: 'key' as const }
    const other = axis.topN != null ? `case when t.${key} = :${otherSlot(side)} then 1 else 0 end, ` : ''
    const from = `cells as t where ${totals.replace(/\bg_/g, 't.g_')}`
    const tie = `t.${key} collate "C"`
    switch (order.by) {
      case 'key':
        return { from, orderBy: `${other}${tie} ${order.direction === 'desc' ? 'desc' : 'asc'}` }
      case 'total': {
        const v = order.absolute ? 'abs(t.value)' : 't.value'
        return { from, orderBy: `${other}${v} ${order.direction === 'asc' ? 'asc' : 'desc'} nulls last, ${tie}` }
      }
      case 'column': {
        generated.nexus_pivot_rows_by_column = order.column
        return {
          from: `cells as t\n    left join cells as by_column on by_column.row_key = t.row_key and by_column.g_row = 0 and by_column.g_col = 0 and by_column.col_key = :nexus_pivot_rows_by_column\n    where ${totals.replace(/\bg_/g, 't.g_')}`,
          orderBy: `${other}by_column.value ${order.direction === 'asc' ? 'asc' : 'desc'} nulls last, ${tie}`,
        }
      }
      case 'list': {
        if (!Array.isArray(order.values) || order.values.some((v) => typeof v !== 'string')) {
          throw new StatementError('A pivot list order takes a list of keys')
        }
        if (order.values.length === 0) return { from, orderBy: `${other}${tie}` }
        const slot = `nexus_pivot_${side}_list`
        generated[slot] = [...order.values]
        return {
          from,
          orderBy: `${other}coalesce(array_position(cast(:${slot} as text[]), t.${key}), ${order.values.length + 1}), ${tie}`,
        }
      }
      default: {
        const unknown: never = order
        throw new StatementError(`Unknown pivot order ${JSON.stringify(unknown)}`)
      }
    }
  }
  const rowOrder = orderOf(rows, 'rows')
  const colOrder = orderOf(columns ?? { column: '' }, 'columns')

  // --- the statement -----------------------------------------------------------
  const ctes: Array<string> = [`${SOURCE} as (\n${base}\n)`]
  if (dateAxis) {
    const periods = periodSpine(spec.dates!)
    generated.nexus_pivot_period = periods.map((p) => p.key)
    generated.nexus_pivot_period_start = periods.map((p) => p.start)
    generated.nexus_pivot_period_end = periods.map((p) => p.end)
    ctes.push(`spine as (
  select period, period_start, period_end
  from unnest(
    cast(:nexus_pivot_period as text[]),
    cast(:nexus_pivot_period_start as text[]),
    cast(:nexus_pivot_period_end as text[])
  ) as periods(period, period_start, period_end)
)`)
  }
  ctes.push(`base as (\n  ${baseParts.join('\n  union all\n  ')}\n)`)
  ctes.push(...foldCtes)
  ctes.push(`folded as (
  select base.is_spine, ${foldedRow} as row_key, ${foldedCol} as col_key, ${isRatio ? 'base.m_num, base.m_den' : 'base.m_num'}
  from base${foldJoins.join('')}
)`)
  ctes.push(`grouped as (
  select
    row_key,
    col_key,
    grouping(row_key) as g_row,
    grouping(col_key) as g_col,
    ${value} as value
  from folded
  group by grouping sets ((row_key, col_key), (row_key), (col_key), ())
)`)
  // A null key that is not a total only comes from a spine filler row (or
  // the missing column axis): those cells go.
  ctes.push(`cells as (
  select row_key, col_key, g_row, g_col, value
  from grouped
  where not (g_row = 0 and row_key is null)
    and not (g_col = 0 and col_key is null)
)`)
  ctes.push(`row_orders as (
  select t.row_key, row_number() over (order by ${rowOrder.orderBy}) as row_order
  from ${rowOrder.from}
)`)
  ctes.push(`col_orders as (
  select t.col_key, row_number() over (order by ${colOrder.orderBy}) as col_order
  from ${colOrder.from}
)`)

  const sql = `with ${ctes.join(',\n')}
select
  cells.row_key,
  row_orders.row_order,
  cells.col_key,
  col_orders.col_order,
  cells.g_row as is_total_row,
  cells.g_col as is_total_col,
  cells.value
from cells
left join row_orders on row_orders.row_key = cells.row_key
left join col_orders on col_orders.col_key = cells.col_key
order by is_total_row, row_orders.row_order, is_total_col, col_orders.col_order`

  return { statement: sql, values: { ...values, ...generated } }
}

// ---------------------------------------------------------------------------
// Reading the result
// ---------------------------------------------------------------------------

/**
 * The cells of a pivot, placed: `cells.get(rowKey).get(colKey)`, the Total
 * column by row (`rowTotals`), the Total row by column (`columnTotals`) and
 * the grand total. `columnKeys` is empty when there is no column axis.
 */
export type PivotCells = {
  rowKeys: Array<string>
  columnKeys: Array<string>
  cells: Map<string, Map<string, number | null>>
  rowTotals: Map<string, number | null>
  columnTotals: Map<string, number | null>
  grandTotal: number | null
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function flag(value: unknown): boolean {
  return value === 1 || value === true || value === '1' || value === 'true'
}

/**
 * Place a pivot statement's rows. Nothing is computed here: every value and
 * total came from the statement, and the order is its `row_order` /
 * `col_order`. Numbers may arrive as strings (Postgres `numeric`, `bigint`).
 */
export function readPivotCells(rows: ReadonlyArray<Record<string, unknown>>): PivotCells {
  const rowOrder = new Map<string, number>()
  const colOrder = new Map<string, number>()
  const cells = new Map<string, Map<string, number | null>>()
  const rowTotals = new Map<string, number | null>()
  const columnTotals = new Map<string, number | null>()
  let grandTotal: number | null = null
  for (const r of rows) {
    const totalRow = flag(r.is_total_row)
    const totalCol = flag(r.is_total_col)
    const rowKey = r.row_key == null ? null : String(r.row_key)
    const colKey = r.col_key == null ? null : String(r.col_key)
    const value = num(r.value)
    if (rowKey != null && !totalRow) rowOrder.set(rowKey, num(r.row_order) ?? Number.MAX_SAFE_INTEGER)
    if (colKey != null && !totalCol) colOrder.set(colKey, num(r.col_order) ?? Number.MAX_SAFE_INTEGER)
    if (totalRow && totalCol) grandTotal = value
    else if (totalRow && colKey != null) columnTotals.set(colKey, value)
    else if (totalCol && rowKey != null) rowTotals.set(rowKey, value)
    else if (rowKey != null && colKey != null) {
      const row = cells.get(rowKey) ?? new Map<string, number | null>()
      row.set(colKey, value)
      cells.set(rowKey, row)
    }
  }
  const sorted = (m: Map<string, number>) => [...m.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k)
  return { rowKeys: sorted(rowOrder), columnKeys: sorted(colOrder), cells, rowTotals, columnTotals, grandTotal }
}
