import {
  distinctStatement,
  StatementError,
  tableStatements,
  type Filter,
  type SlotValues,
  type Sort,
  type TableStatements,
} from '@nexus/query'
import {
  Card,
  ColumnsMenu,
  ExportButton,
  FilterChip,
  Pager,
  RangeChip,
  SearchBox,
  Table,
  Tabs,
  type Column,
  type Option,
} from '@nexus/ui'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { useQuery } from '../hooks/hooks'
import { Inspector } from '../overlays/inspector'
import { useNexus, type Row } from '../hooks/provider'

export type DataTableColumn<R extends Row = Row> = Column<R> & {
  /**
   * Filter by this column, as a chip in the toolbar:
   * - the values to offer (`in` the picked ones);
   * - `distinct`: the column's own values, read with one more statement (a text column);
   * - `boolean`: Yes / No (`= true` or `= false`), for a boolean column;
   * - `range`: at least / at most, for a number column.
   */
  filter?: ReadonlyArray<string | Option> | 'distinct' | 'boolean' | 'range'
  /** The search box matches this column. */
  searchable?: boolean
  /** Never drawn; still searchable, filterable (its chip shows) and exported. */
  hidden?: boolean
  /** Not drawn until the reader ticks it in the Columns menu; always exported. */
  optional?: boolean
  /** False leaves the column out of the CSV (a column of buttons). Default true. */
  exported?: boolean
}

/** A named starting point: filters, sort and hidden columns. */
export type TableView = {
  key: string
  label: ReactNode
  filters?: ReadonlyArray<Filter>
  sorts?: ReadonlyArray<Sort>
  /** Column keys this view does not show. */
  hidden?: ReadonlyArray<string>
}

export type DataTableProps<R extends Row = Row> = {
  /** The page's statement. Search, filters, sort and paging wrap it; see `tableStatements`. */
  statement: string
  values?: SlotValues
  columns: ReadonlyArray<DataTableColumn<R>>
  /** The column whose value tells rows apart. */
  rowKey: string
  title?: ReactNode
  description?: ReactNode
  views?: ReadonlyArray<TableView>
  /** Default: the first view. */
  defaultView?: string
  /** The sort before anyone clicks a header, when there are no views. */
  sorts?: ReadonlyArray<Sort>
  /**
   * The search's own predicate in place of matching the `searchable`
   * columns: see `TableRequest.search.clause` (`:nexus_term` is the term).
   * Setting it shows the search box.
   */
  searchClause?: string
  /** The search box's placeholder. */
  searchPlaceholder?: string
  /** Rows per page. Default 100. */
  pageSize?: number
  /** Shows an Export button that downloads every row as this file. */
  exportFilename?: string
  onRowClick?: (row: R) => void
  /** More controls in the header, before Export. */
  actions?: ReactNode
  /** More controls in the toolbar, after the filter chips. */
  toolbar?: ReactNode
  /** A row under the toolbar (a bulk-edit bar, a notice). */
  notice?: ReactNode
  /**
   * The view, search and picked filters, when the page holds them (in the
   * URL, say, or to act on the same rows). Omitted, the table holds its own.
   * Give `onStateChange` with it.
   */
  state?: TableState
  onStateChange?: (next: TableState) => void
  /** Names the block for the app's inspector tabs (comments). */
  id?: string
  className?: string
}

const SEARCH_DELAY_MS = 250

/** What a reader changes: the view, the search, the picked filter values and the columns shown. */
export type TableState = {
  view: string
  search: string
  /**
   * Picked values by column key; a column with none picked may be absent. A
   * `boolean` column holds `'true'` and/or `'false'`; a `range` column holds
   * `[least, most]`, either end '' for open.
   */
  picked: Readonly<Record<string, ReadonlyArray<string>>>
  /**
   * The keys of the columns drawn, when the reader chose them; null or
   * absent: every column that is not `optional`. In `usePageState` defaults
   * give it `null`, which keeps the choice in the URL.
   */
  columns?: ReadonlyArray<string> | null
}

/**
 * The filters a table applies in a state: the view's own, then each column's
 * picks. A page that acts on "the rows the table shows" sends these, with
 * the search, to its action. Give the columns when any filter is `boolean`
 * or `range`; without them every pick is a list (`in`).
 */
export function tableFilters(
  views: ReadonlyArray<TableView>,
  state: TableState,
  columns: ReadonlyArray<Pick<DataTableColumn, 'key' | 'filter'>> = [],
): Array<Filter> {
  const kind = new Map(columns.map((c) => [c.key, c.filter]))
  const picks: Array<Filter> = []
  for (const [column, list] of Object.entries(pickedLists(state.picked))) {
    const filter = kind.get(column)
    if (filter === 'boolean') {
      const yes = list.includes('true')
      const no = list.includes('false')
      if (yes !== no) picks.push({ column, op: 'eq', value: yes })
    } else if (filter === 'range') {
      const [least, most] = [numberOrNull(list[0]), numberOrNull(list[1])]
      if (least !== null) picks.push({ column, op: 'gte', value: least })
      if (most !== null) picks.push({ column, op: 'lte', value: most })
    } else {
      picks.push({ column, op: 'in', value: list })
    }
  }
  return [...(viewOf(views, state.view)?.filters ?? []), ...picks]
}

function numberOrNull(text: string | undefined): number | null {
  if (text === undefined || text.trim() === '') return null
  const value = Number(text.replace(/[$,\s]/g, ''))
  return Number.isFinite(value) ? value : null
}

const BOOLEAN_OPTIONS: ReadonlyArray<Option> = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' },
]

/** The view by key; an unknown key (an old link) is the first view, never no view. */
function viewOf(views: ReadonlyArray<TableView>, key: string): TableView | undefined {
  return views.find((v) => v.key === key) ?? views[0]
}

/** Picks that are lists of text with something in them: a hand-edited link can hold anything. */
function pickedLists(picked: TableState['picked']): Record<string, Array<string>> {
  const out: Record<string, Array<string>> = {}
  for (const [column, list] of Object.entries(picked ?? {})) {
    if (Array.isArray(list) && list.length > 0) out[column] = list.map(String)
  }
  return out
}

/** An export stops here (a server returns a bounded result). */
export const EXPORT_ROW_LIMIT = 8000

/**
 * A table fed by a statement. Every search, filter, sort and page change
 * builds a new statement (`tableStatements`) and runs it through the app's
 * `query`; nothing is filtered or sorted in the browser.
 */
export function DataTable<R extends Row = Row>({
  statement,
  values = {},
  columns,
  rowKey,
  title,
  description,
  views = [],
  defaultView,
  sorts: defaultSorts = [],
  searchClause,
  searchPlaceholder,
  pageSize = 100,
  exportFilename,
  onRowClick,
  actions,
  toolbar,
  notice,
  state: controlled,
  onStateChange,
  id,
  className,
}: DataTableProps<R>) {
  const { query } = useNexus()
  const [own, setOwn] = useState<TableState>(() => ({
    view: defaultView ?? views[0]?.key ?? '',
    search: '',
    picked: {},
  }))
  const state = controlled ?? own
  // The latest state and callback, for the search timer: a pick made while
  // it waits must not be undone by the state it saw when it started.
  const latest = useRef({ state, onStateChange, controlled })
  latest.current = { state, onStateChange, controlled }
  const setState = (patch: Partial<TableState>) => {
    const current = latest.current
    const next = { ...current.state, ...patch }
    if (!current.controlled) setOwn(next)
    current.onStateChange?.(next)
  }
  const viewKey = state.view
  const term = state.search
  const picked = useMemo(() => pickedLists(state.picked), [state.picked])
  const chosenColumns = Array.isArray(state.columns) ? state.columns.map(String) : null
  const view = viewOf(views, viewKey)
  // The box shows what is typed; the search runs on it after a pause.
  const [text, setText] = useState(term)
  const [sorts, setSorts] = useState<ReadonlyArray<Sort>>(view?.sorts ?? defaultSorts)
  const [page, setPage] = useState(0)

  // A search set from outside (a link, a reset) shows in the box. The term
  // this table just wrote is not "from outside": syncing it back would drop
  // a key typed since.
  const sent = useRef(term)
  useEffect(() => {
    if (term === sent.current) return
    sent.current = term
    setText(term)
  }, [term])
  useEffect(() => {
    if (text === term) return
    const timer = setTimeout(() => {
      sent.current = text
      setState({ search: text })
      setPage(0)
    }, SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
    // Only typing starts the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])
  // A view set from outside brings its own sort, as a tab click does.
  const [sortedFor, setSortedFor] = useState(viewKey)
  if (sortedFor !== viewKey) {
    setSortedFor(viewKey)
    setSorts(view?.sorts ?? defaultSorts)
    setPage(0)
  }

  const searchColumns = useMemo(() => columns.filter((c) => c.searchable).map((c) => c.key), [columns])
  const filters = useMemo<Array<Filter>>(
    () => tableFilters(views, state, columns),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [views, viewKey, picked, columns],
  )

  const valuesKey = JSON.stringify(values)
  // New values (another window, another pick) are another set of rows: back
  // to the first page.
  const [pagedFor, setPagedFor] = useState(valuesKey)
  if (pagedFor !== valuesKey) {
    setPagedFor(valuesKey)
    setPage(0)
  }
  const built = useMemo<{ statements: TableStatements | null; error: string | null }>(() => {
    try {
      return {
        statements: tableStatements(statement, values, {
          search: { term, columns: searchColumns, clause: searchClause },
          filters,
          // The row key last, so rows that tie keep one order and paging
          // neither repeats nor skips a row.
          sorts: sorts.some((s) => s.column === rowKey) ? [...sorts] : [...sorts, { column: rowKey, direction: 'asc' }],
          page: { index: page, size: pageSize },
        }),
        error: null,
      }
    } catch (error) {
      if (error instanceof StatementError) return { statements: null, error: error.message }
      throw error
    }
    // `values` is compared by content.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statement, valuesKey, term, searchColumns, searchClause, filters, sorts, rowKey, page, pageSize])

  const enabled = built.statements !== null
  const rows = useQuery(built.statements?.rows ?? '', built.statements?.values, { enabled, label: 'Rows' })
  const count = useQuery(built.statements?.count ?? '', built.statements?.values, { enabled, label: 'Row count' })
  const total = count.rows[0]?.total
  // A write can shrink the set under the current page (sign off the last
  // rows of a worklist): step back to the last page that has rows.
  const totalRows = typeof total === 'number' ? total : total == null ? null : Number(total)
  useEffect(() => {
    if (totalRows === null || count.fetching || page === 0) return
    const last = Math.max(0, Math.ceil(totalRows / pageSize) - 1)
    if (page > last) setPage(last)
  }, [totalRows, count.fetching, page, pageSize])
  // In this view: `hidden` columns are left out of the table but keep their
  // chips and their place in the export; a view's own hidden ones go entirely.
  // `optional` ones are drawn when the reader ticks them.
  const inView = columns.filter((c) => !view?.hidden?.includes(c.key))
  const choosable = inView.filter((c) => !c.hidden)
  const shownKeys = chosenColumns ?? choosable.filter((c) => !c.optional).map((c) => c.key)
  const shown = choosable.filter((c) => shownKeys.includes(c.key))
  const hasOptional = columns.some((c) => c.optional)

  const chooseView = (key: string) => setState({ view: key, picked: {} })

  const exportRows = async () => {
    if (!built.statements) return
    const result = await query(`${built.statements.all}\nlimit ${EXPORT_ROW_LIMIT}`, built.statements.values)
    download(exportFilename ?? 'export.csv', toCsv(inView.filter((c) => c.exported !== false), result.rows))
  }

  const filterable = inView.filter((c) => typeof c.filter === 'string' || (c.filter && c.filter.length > 0))

  return (
    <Card
      className={className}
      title={title}
      description={description}
      action={
        <>
          {actions}
          {hasOptional && (
            <ColumnsMenu
              columns={choosable.map((c) => ({ key: c.key, label: c.label }))}
              shown={shownKeys}
              onShownChange={(next) => setState({ columns: next })}
              onReset={chosenColumns ? () => setState({ columns: null }) : undefined}
            />
          )}
          {exportFilename && <ExportButton onExport={exportRows} />}
          <Inspector id={id} queries={[rows.inspect, count.inspect]} />
        </>
      }
    >
      <div data-block="data-table" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {views.length > 1 && (
            <Tabs tabs={views.map((v) => ({ key: v.key, label: v.label }))} value={viewKey} onValueChange={chooseView} />
          )}
          {(searchColumns.length > 0 || searchClause) && (
            <SearchBox value={text} onValueChange={setText} placeholder={searchPlaceholder} />
          )}
          {filterable.map((column) => {
            const chip = {
              label: column.label,
              selected: [...(picked[column.key] ?? [])],
              onSelectedChange: (list: Array<string>) => {
                setState({ picked: { ...picked, [column.key]: list } })
                setPage(0)
              },
            }
            if (column.filter === 'range') {
              const [least = '', most = ''] = picked[column.key] ?? []
              return (
                <RangeChip
                  key={column.key}
                  label={column.label}
                  value={[least, most]}
                  onValueChange={(next) => chip.onSelectedChange(next[0] || next[1] ? next : [])}
                />
              )
            }
            if (column.filter === 'distinct') {
              return <DistinctFilterChip key={column.key} statement={statement} values={values} column={column.key} {...chip} />
            }
            const options =
              column.filter === 'boolean'
                ? BOOLEAN_OPTIONS
                : (column.filter as ReadonlyArray<string | Option>).map((o) => (typeof o === 'string' ? { value: o, label: o } : o))
            return <FilterChip key={column.key} options={options} {...chip} />
          })}
          {toolbar}
        </div>
        {notice}
        <Table
          columns={shown}
          rows={rows.rows as Array<R>}
          rowKey={rowKey}
          sorts={sorts}
          onSortChange={(next) => {
            setSorts(next)
            setPage(0)
          }}
          onRowClick={onRowClick}
          loading={rows.loading}
          fetching={rows.fetching}
          error={built.error ?? rows.error}
        />
        <div className="flex justify-end">
          <Pager
            page={page}
            pageSize={pageSize}
            total={typeof total === 'number' ? total : total == null ? null : Number(total)}
            onPageChange={setPage}
          />
        </div>
      </div>
    </Card>
  )
}

function toCsv(columns: ReadonlyArray<Column<never>>, rows: ReadonlyArray<Row>): string {
  const escape = (value: unknown) => {
    if (value === null || value === undefined) return ''
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value)
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const header = columns.map((c) => escape(typeof c.label === 'string' ? c.label : c.key))
  const lines = rows.map((row) => columns.map((c) => escape(row[c.key])).join(','))
  return [header.join(','), ...lines].join('\n')
}

function download(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  URL.revokeObjectURL(url)
}

/** A filter chip offering a column's own values. */
function DistinctFilterChip({
  statement,
  values,
  column,
  ...chip
}: {
  statement: string
  values?: SlotValues
  column: string
  label: ReactNode
  selected: Array<string>
  onSelectedChange: (list: Array<string>) => void
}) {
  const distinct = useMemo(() => {
    try {
      return distinctStatement(statement, column)
    } catch {
      return null
    }
  }, [statement, column])
  const { rows } = useQuery(distinct ?? '', values, { enabled: distinct !== null, label: `${column} values` })
  const options = rows.map((r) => String(r.value)).map((v) => ({ value: v, label: v }))
  return <FilterChip options={options} {...chip} />
}
