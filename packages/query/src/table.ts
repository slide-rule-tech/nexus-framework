/**
 * Table statements: a page's statement wrapped for one view of a table:
 * search, filters, sort and one page of rows, plus the row count and the
 * full result for export.
 *
 * The wrap is plain text around the page's statement, so its own slots and
 * optional clauses go through `prepare` unchanged. Everything the person
 * typed or picked travels as a slot value (`:nexus_search`,
 * `:nexus_filter_0`, …) and is bound by the server, never written into the
 * SQL. Column names are checked identifiers, quoted unless plain; page numbers are checked
 * integers. Postgres SQL (`ilike`, `cast(… as text)`, `nulls last`).
 */

import { isEmptyValue, slotsOf, StatementError, type SlotValue, type SlotValues } from './statement'

export type SortDirection = 'asc' | 'desc'

export type Sort = { column: string; direction: SortDirection }

/**
 * - `eq` … `gte` compare with `value`; `neq` and `not_in` keep rows with no value.
 * - `in` / `not_in` take a list; an empty list means no filter.
 * - `contains` is a case-insensitive substring match.
 * - `empty` / `not_empty` take no value: null or a blank string.
 */
export type FilterOp =
  | 'eq'
  | 'neq'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'in'
  | 'not_in'
  | 'contains'
  | 'empty'
  | 'not_empty'

export type Filter = { column: string; op: FilterOp; value?: SlotValue }

export type TableRequest = {
  /** A term matched, case-insensitively, anywhere in any of `columns`. */
  search?: {
    term: string
    columns?: ReadonlyArray<string>
    /**
     * The page's own match instead of `columns`: a predicate over the rows'
     * columns (bare names), where `:nexus_term` is the trimmed term. For a
     * search that must equal another (the predicate a bulk action writes
     * with), or that reads a column in a way `ilike` cannot (an amount).
     */
    clause?: string
  }
  /** All must hold. */
  filters?: ReadonlyArray<Filter>
  /** First sort first. */
  sorts?: ReadonlyArray<Sort>
  /** Zero-based page index and rows per page. Omitted: every row. */
  page?: { index: number; size: number }
}

export type TableStatements = {
  /** The page of rows asked for. */
  rows: string
  /** One row, one column: `total`, the row count under the search and filters. */
  count: string
  /** Every row under the search, filters and sort: what an export downloads. */
  all: string
  /** The page's own values plus the generated slots' values. */
  values: SlotValues
}

/** Slots this module generates start with this; a page's own must not. */
export const RESERVED_SLOT_PREFIX = 'nexus_'

const ALIAS = 'nexus_rows'

/** Wrap `statement` for one view of a table. */
export function tableStatements(
  statement: string,
  values: SlotValues,
  request: TableRequest,
): TableStatements {
  const base = baseOf(statement)
  const generated: Record<string, SlotValue> = {}
  const where: Array<string> = []

  const term = request.search?.term.trim() ?? ''
  const searchColumns = request.search?.columns ?? []
  const searchClause = request.search?.clause?.trim()
  if (term && searchClause) {
    generated.nexus_term = term
    where.push(`(${searchClause})`)
  } else if (term && searchColumns.length > 0) {
    generated.nexus_search = `%${escapeLike(term)}%`
    where.push(
      `(${searchColumns.map((c) => `cast(${column(c)} as text) ilike :nexus_search`).join(' or ')})`,
    )
  }

  ;(request.filters ?? []).forEach((filter, i) => {
    const clause = filterClause(filter, `nexus_filter_${i}`, generated)
    if (clause) where.push(clause)
  })

  const from = `select * from (\n${base}\n) as ${ALIAS}`
  const whereSql = where.length > 0 ? `\nwhere ${where.join('\n  and ')}` : ''
  const sorts = request.sorts ?? []
  const orderSql =
    sorts.length > 0
      ? `\norder by ${sorts
          .map((s) =>
            s.direction === 'desc' ? `${column(s.column)} desc nulls last` : `${column(s.column)} asc nulls first`,
          )
          .join(', ')}`
      : ''

  let pageSql = ''
  if (request.page) {
    const { index, size } = request.page
    if (!Number.isInteger(index) || index < 0) throw new StatementError(`Page index ${index} is not a whole number ≥ 0`)
    if (!Number.isInteger(size) || size < 1) throw new StatementError(`Page size ${size} is not a whole number ≥ 1`)
    pageSql = `\nlimit ${size} offset ${index * size}`
  }

  return {
    rows: `${from}${whereSql}${orderSql}${pageSql}`,
    count: `select cast(count(*) as integer) as total from (\n${base}\n) as ${ALIAS}${whereSql}`,
    all: `${from}${whereSql}${orderSql}`,
    values: { ...values, ...generated },
  }
}

function filterClause(filter: Filter, slot: string, generated: Record<string, SlotValue>): string | null {
  const col = column(filter.column)
  const { op, value } = filter
  switch (op) {
    case 'empty':
      return `(${col} is null or cast(${col} as text) = '')`
    case 'not_empty':
      return `(${col} is not null and cast(${col} as text) <> '')`
    case 'in':
    case 'not_in': {
      if (!Array.isArray(value)) {
        throw new StatementError(`The ${op} filter on ${filter.column} needs a list`)
      }
      if (value.length === 0) return null
      generated[slot] = value
      return op === 'in' ? `${col} in (:${slot})` : `(${col} is null or ${col} not in (:${slot}))`
    }
    case 'contains': {
      const text = String(value ?? '').trim()
      if (!text) return null
      generated[slot] = `%${escapeLike(text)}%`
      return `cast(${col} as text) ilike :${slot}`
    }
    case 'eq':
    case 'neq':
    case 'lt':
    case 'lte':
    case 'gt':
    case 'gte': {
      if (value === undefined || Array.isArray(value)) {
        throw new StatementError(`The ${op} filter on ${filter.column} needs one value`)
      }
      if (value === null) {
        if (op === 'eq') return `${col} is null`
        if (op === 'neq') return `${col} is not null`
        throw new StatementError(`The ${op} filter on ${filter.column} cannot compare with null`)
      }
      if (isEmptyValue(value)) return null
      generated[slot] = value
      // Like not_in: "not X" keeps the rows that have no value.
      if (op === 'neq') return `(${col} is null or ${col} <> :${slot})`
      return `${col} ${COMPARISON[op]} :${slot}`
    }
    default: {
      const unknown: never = op
      throw new StatementError(`Unknown filter operator ${String(unknown)}`)
    }
  }
}

const COMPARISON = { eq: '=', neq: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const

/**
 * The distinct values of one column of `statement`, as text in a column
 * `value`, for a filter's options: nulls left out, in order, at most `limit`.
 * Run it with the statement's own values.
 */
export function distinctStatement(statement: string, name: string, limit = 200): string {
  if (!Number.isInteger(limit) || limit < 1) throw new StatementError(`limit must be a positive integer, not ${limit}`)
  const col = column(name)
  return `select distinct cast(${col} as text) as value from (\n${baseOf(statement)}\n) as ${ALIAS}\nwhere ${col} is not null\norder by 1\nlimit ${limit}`
}

/**
 * The statement to wrap: leading blank lines and a trailing `;` go,
 * indentation stays. Throws when it uses a reserved (`nexus_`) slot. Shared
 * with the pivot statement.
 */
export function baseOf(statement: string): string {
  const clash = slotsOf(statement).find((name) => name.startsWith(RESERVED_SLOT_PREFIX))
  if (clash) {
    throw new StatementError(
      `:${clash} starts with "${RESERVED_SLOT_PREFIX}", which generated statements keep for their own slots`,
    )
  }
  return statement.replace(/^\s*\n/, '').replace(/;?\s*$/, '')
}

/** A result column on the wrapped statement. */
function column(name: string): string {
  return qualifiedColumn(ALIAS, name)
}

/**
 * A column of the relation `alias`, checked. A plain lower-case name is
 * written bare (after the alias even a keyword is a column name, so
 * `nexus_rows.order` is fine); anything else is a quoted identifier. Shared
 * with the pivot statement.
 */
export function qualifiedColumn(alias: string, name: string): string {
  if (typeof name !== 'string' || !name || name.length > 128) {
    throw new StatementError(`"${String(name)}" is not a column name`)
  }
  return /^[a-z_][a-z0-9_]*$/.test(name) ? `${alias}.${name}` : `${alias}."${name.replace(/"/g, '""')}"`
}

/** `%` and `_` match literally inside the term; `\` is Postgres's default LIKE escape. */
function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (c) => `\\${c}`)
}
