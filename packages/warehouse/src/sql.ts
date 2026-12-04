/**
 * SQL text helpers for Postgres. Pure — no Node, no driver — so both a Convex
 * V8 function and the browser can import them.
 *
 * Assumes `standard_conforming_strings = on` (the default since 9.1, and
 * asserted by the adapter on every connection): a single-quoted literal has
 * exactly ONE escape, the doubled quote. Backslashes and newlines are ordinary
 * characters.
 */

export type ColumnType =
  'STRING' | 'INTEGER' | 'FLOAT' | 'BOOLEAN' | 'TIMESTAMP' | 'DATE' | 'JSON'

export type ColumnDef = {
  name: string
  type: ColumnType
  mode: 'REQUIRED' | 'NULLABLE' | 'REPEATED'
}

/** The Postgres type each contract type is created as. */
export const PG_TYPES: Record<ColumnType, string> = {
  STRING: 'text',
  INTEGER: 'bigint',
  FLOAT: 'double precision',
  BOOLEAN: 'boolean',
  TIMESTAMP: 'timestamptz',
  DATE: 'date',
  JSON: 'jsonb',
}

const IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/

/** Throws unless `name` is a plain lower_snake_case identifier. */
export function assertIdentifier(name: string): string {
  if (!IDENTIFIER_RE.test(name)) {
    throw new Error(`"${name}" is not a plain lower_snake_case identifier`)
  }
  return name
}

/** `"name"` with embedded quotes doubled — for identifiers we did not choose. */
export function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

/**
 * Escape a value for a single-quoted Postgres string literal: double the
 * quote, nothing else. A NUL byte cannot be stored in `text` at all, so it is
 * refused here rather than failing inside the statement.
 */
export function escapeSqlString(value: string): string {
  if (value.includes('\u0000')) {
    throw new Error('A string value may not contain a NUL character')
  }
  return value.replace(/'/g, "''")
}

/** A complete single-quoted literal. */
export function stringLiteral(value: string): string {
  return `'${escapeSqlString(value)}'`
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/**
 * Render one value as a typed Postgres literal, throwing if it doesn't fit
 * the column's type. TIMESTAMP values are epoch milliseconds, DATE values
 * `YYYY-MM-DD`, JSON values JSON TEXT.
 */
export function sqlLiteral(
  column: { name: string; type: ColumnType },
  value: unknown,
): string {
  if (value === null || value === undefined) {
    return `CAST(NULL AS ${PG_TYPES[column.type]})`
  }
  switch (column.type) {
    case 'STRING':
      return `'${escapeSqlString(String(value))}'`
    case 'INTEGER': {
      const n = Number(value)
      if (!Number.isInteger(n)) {
        throw new Error(`Column ${column.name} expects an integer`)
      }
      return `CAST(${n} AS bigint)`
    }
    case 'FLOAT': {
      const n = Number(value)
      if (!Number.isFinite(n)) {
        throw new Error(`Column ${column.name} expects a finite number`)
      }
      return `CAST(${n} AS double precision)`
    }
    case 'BOOLEAN': {
      if (typeof value !== 'boolean') {
        throw new Error(`Column ${column.name} expects a boolean`)
      }
      return value ? 'TRUE' : 'FALSE'
    }
    case 'TIMESTAMP': {
      const ms = Number(value)
      if (!Number.isFinite(ms)) {
        throw new Error(`Column ${column.name} expects epoch milliseconds`)
      }
      // Exact: an integer count of milliseconds times a 1 ms interval, no
      // float seconds involved.
      return `(TIMESTAMPTZ 'epoch' + ${Math.trunc(ms)} * INTERVAL '1 millisecond')`
    }
    case 'DATE': {
      const text = String(value)
      if (!DATE_RE.test(text)) {
        throw new Error(`Column ${column.name} expects a YYYY-MM-DD date`)
      }
      return `DATE '${text}'`
    }
    case 'JSON': {
      if (typeof value !== 'string') {
        throw new Error(`Column ${column.name} expects JSON text`)
      }
      try {
        JSON.parse(value)
      } catch {
        throw new Error(`Column ${column.name} is not valid JSON`)
      }
      return `CAST('${escapeSqlString(value)}' AS jsonb)`
    }
  }
}

/**
 * The bind-parameter form of `sqlLiteral`: the placeholder expression (with
 * its cast) and the value to bind. Used by the write path, where nothing is
 * interpolated at all.
 */
export function sqlParam(
  column: { name: string; type: ColumnType },
  value: unknown,
  index: number,
): { expr: string; value: unknown } {
  // Validate exactly as the literal form does.
  sqlLiteral(column, value)
  const p = `$${index}`
  if (value === null || value === undefined) {
    return { expr: `CAST(${p} AS ${PG_TYPES[column.type]})`, value: null }
  }
  switch (column.type) {
    case 'STRING':
      return { expr: `CAST(${p} AS text)`, value: String(value) }
    case 'INTEGER':
      return { expr: `CAST(${p} AS bigint)`, value: String(Number(value)) }
    case 'FLOAT':
      return { expr: `CAST(${p} AS double precision)`, value: Number(value) }
    case 'BOOLEAN':
      return { expr: `CAST(${p} AS boolean)`, value }
    case 'TIMESTAMP':
      return {
        expr: `(TIMESTAMPTZ 'epoch' + CAST(${p} AS bigint) * INTERVAL '1 millisecond')`,
        value: String(Math.trunc(Number(value))),
      }
    case 'DATE':
      return { expr: `CAST(${p} AS date)`, value: String(value) }
    case 'JSON':
      return { expr: `CAST(${p} AS jsonb)`, value: String(value) }
  }
}
