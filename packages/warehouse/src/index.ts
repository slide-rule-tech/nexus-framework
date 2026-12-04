/**
 * @nexus/warehouse — a Postgres warehouse behind the four-action contract
 * (executeQuery / ensureTable / ensureView / loadRows) plus transactional
 * app-table writes (upsertRows / applyWrites).
 *
 * Plain TypeScript over the `pg` driver: no Convex imports, so it can be
 * mounted from a Convex `'use node'` action, a script, or a test. Read
 * `README.md` for the result-value mapping (it is deliberately the shape the
 * BigQuery adapter returned).
 */

import pg from 'pg'
import { parse as parsePgArray } from 'postgres-array'

import { assertReadOnlySql } from './readOnly'
import {
  PG_TYPES,
  assertIdentifier,
  quoteIdentifier,
  sqlParam,
  type ColumnDef,
  type ColumnType,
} from './sql'

export * from './sql'
export { assertReadOnlySql, ReadOnlyViolation } from './readOnly'

// ─── Pool ─────────────────────────────────────────────────────────────────────

export type PoolOptions = {
  /** `search_path` for every connection, e.g. `analytics, public`. */
  searchPath?: string
  /** `statement_timeout` in ms (in addition to whatever the role sets). */
  statementTimeoutMs?: number
  /** Max connections. Small on purpose: every warm action container has one pool. */
  max?: number
  applicationName?: string
}

const pools = new Map<string, pg.Pool>()

const SEARCH_PATH_RE = /^[a-z_][a-z0-9_]*(\s*,\s*[a-z_][a-z0-9_]*)*$/

/**
 * A pool for a connection string, created once per (string, options) and
 * reused for the life of the process. Every connection runs in UTC — the
 * value mapping below reads timestamps as text and depends on it.
 */
export function getPool(
  connectionString: string,
  options: PoolOptions = {},
): pg.Pool {
  if (!connectionString) throw new Error('getPool: connection string is empty')
  const searchPath = options.searchPath?.trim() || ''
  if (searchPath && !SEARCH_PATH_RE.test(searchPath)) {
    throw new Error(
      `search_path "${searchPath}" must be a comma-separated list of plain schema names`,
    )
  }
  const key = JSON.stringify([
    connectionString,
    searchPath,
    options.statementTimeoutMs ?? null,
    options.max ?? null,
  ])
  const existing = pools.get(key)
  if (existing) return existing

  // Session settings travel in the startup packet (`options`), so they are in
  // force before the first statement — no race with a queued `SET`.
  const settings = [
    'timezone=UTC',
    'standard_conforming_strings=on',
    'intervalstyle=iso_8601',
    // The dbt ledger views are very large expressions; JIT spends seconds
    // compiling one on every read (9 s for `select count(*) from ledger`
    // against 60 ms) and saves nothing on queries this size.
    'jit=off',
  ]
  if (searchPath) settings.push(`search_path=${searchPath.replace(/\s+/g, '')}`)
  if (options.statementTimeoutMs) {
    settings.push(`statement_timeout=${Math.trunc(options.statementTimeoutMs)}`)
  }
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 30_000,
    allowExitOnIdle: true,
    application_name: options.applicationName ?? 'nexus-warehouse',
    options: settings.map((s) => `-c ${s}`).join(' '),
    types: { getTypeParser: getTypeParser as never },
  })
  // An idle client erroring (server restart) must not crash the process.
  pool.on('error', () => {})
  pools.set(key, pool)
  return pool
}

/** Close every pool (tests, scripts). */
export async function closeAllPools(): Promise<void> {
  const all = [...pools.values()]
  pools.clear()
  await Promise.all(all.map((p) => p.end().catch(() => {})))
}

// ─── Value mapping (Postgres text → the BigQuery adapter's JS shapes) ─────────

const OID = {
  bool: 16,
  bytea: 17,
  int8: 20,
  int2: 21,
  int4: 23,
  oid: 26,
  json: 114,
  float4: 700,
  float8: 701,
  date: 1082,
  time: 1083,
  timestamp: 1114,
  timestamptz: 1184,
  interval: 1186,
  timetz: 1266,
  numeric: 1700,
  jsonb: 3802,
  // arrays
  boolArray: 1000,
  int2Array: 1005,
  int4Array: 1007,
  int8Array: 1016,
  float4Array: 1021,
  float8Array: 1022,
  dateArray: 1182,
  timestampArray: 1115,
  timestamptzArray: 1185,
  numericArray: 1231,
  jsonArray: 199,
  jsonbArray: 3807,
} as const

/** INT64 / NUMERIC → number, the way BigQuery's client does (`Number(value)`). */
function toNumber(text: string): number | string {
  const n = Number(text)
  // NaN / Infinity are not valid Convex-serialisable results as numbers in
  // JSON; BigQuery's adapter falls back to the text too.
  return Number.isNaN(n) ? text : n
}

/**
 * `timestamptz` → BigQuery's TIMESTAMP string: ISO-8601 UTC with millisecond
 * precision (`2026-05-17T12:34:56.000Z`), or with nine fractional digits
 * (`…:56.123456000Z`) when the value carries sub-millisecond precision —
 * exactly what `BigQueryTimestamp.value` holds.
 */
export function timestamptzToBigQuery(text: string): string {
  const m =
    /^(\d{4,})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?([+-]\d{2})(?::?(\d{2}))?(?::?(\d{2}))?$/.exec(
      text,
    )
  // BC dates, infinity, or a non-UTC session: hand the text back untouched.
  if (!m) return text
  const [, y, mo, d, h, mi, s, frac = '', offH, offM = '00'] = m
  const micros = frac.padEnd(6, '0')
  let iso: string
  if (offH === '+00' && offM === '00') {
    iso = `${y}-${mo}-${d}T${h}:${mi}:${s}`
  } else {
    const base = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s}${offH}:${offM}`)
    if (Number.isNaN(base.getTime())) return text
    iso = base.toISOString().slice(0, 19)
  }
  return micros.slice(3) === '000'
    ? `${iso}.${micros.slice(0, 3)}Z`
    : `${iso}.${micros}000Z`
}

/** `timestamp` (no zone) → BigQuery's DATETIME string (`2026-05-17T12:34:56`). */
function timestampToBigQueryDatetime(text: string): string {
  return /^\d{4,}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)
    ? text.replace(' ', 'T')
    : text
}

function arrayOf(transform: (text: string) => unknown) {
  return (text: string) => parsePgArray(text, transform)
}

const identity = (text: string) => text
const parseJson = (text: string) => JSON.parse(text)

const PARSERS: Record<number, (text: string) => unknown> = {
  [OID.int8]: toNumber,
  [OID.numeric]: toNumber,
  [OID.date]: identity,
  [OID.time]: identity,
  [OID.timetz]: identity,
  [OID.interval]: identity,
  [OID.timestamp]: timestampToBigQueryDatetime,
  [OID.timestamptz]: timestamptzToBigQuery,
  [OID.json]: parseJson,
  [OID.jsonb]: parseJson,
  // BigQuery BYTES came back as a Buffer, which Convex cannot return; base64
  // text is the closest serialisable thing.
  [OID.bytea]: (text) =>
    text.startsWith('\\x')
      ? Buffer.from(text.slice(2), 'hex').toString('base64')
      : text,
  [OID.int8Array]: arrayOf(toNumber),
  [OID.numericArray]: arrayOf(toNumber),
  [OID.dateArray]: arrayOf(identity),
  [OID.timestampArray]: arrayOf(timestampToBigQueryDatetime),
  [OID.timestamptzArray]: arrayOf(timestamptzToBigQuery),
  [OID.jsonArray]: arrayOf(parseJson),
  [OID.jsonbArray]: arrayOf(parseJson),
}

function getTypeParser(oid: number, format?: string): (value: any) => unknown {
  if (format !== 'binary') {
    const custom = PARSERS[oid]
    if (custom) return custom
  }
  return pg.types.getTypeParser(oid, format as never) as (v: any) => unknown
}

// ─── Named parameters ─────────────────────────────────────────────────────────

/**
 * Rewrite BigQuery-style named parameters (`@name`) to positional ones, for
 * the names present in `parameters` only — so Postgres operators that start
 * with `@` (`@>`, `@@`) and anything inside a string, quoted identifier or
 * comment are left alone. Array values bind as Postgres arrays (use
 * `= any(@ids)`, not `in unnest(@ids)`).
 */
export function bindNamedParameters(
  query: string,
  parameters: Record<string, unknown> | undefined,
): { text: string; values: Array<unknown> } {
  if (!parameters || Object.keys(parameters).length === 0) {
    return { text: query, values: [] }
  }
  const order: Array<string> = []
  const text = query.replace(
    /('(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/)|@([A-Za-z_][A-Za-z0-9_]*)/g,
    (whole, quoted: string | undefined, name: string | undefined) => {
      if (quoted !== undefined || name === undefined) return whole
      if (!(name in parameters)) return whole
      let index = order.indexOf(name)
      if (index === -1) index = order.push(name) - 1
      return `$${index + 1}`
    },
  )
  return { text, values: order.map((name) => parameters[name] ?? null) }
}

// ─── executeQuery ─────────────────────────────────────────────────────────────

export type QueryOutput = {
  rows: Array<Record<string, unknown>>
  /** Result columns in SELECT order — present even when there are no rows. */
  columns: Array<string>
  /** Rows affected, for a write statement. */
  rowCount: number
}

export class WarehouseQueryError extends Error {
  code: string | undefined
  position: string | undefined
  constructor(error: unknown) {
    const e = error as {
      message?: string
      code?: string
      position?: string
      detail?: string
      hint?: string
    }
    const parts = [e?.message ?? String(error)]
    if (e?.detail) parts.push(`Detail: ${e.detail}`)
    if (e?.hint) parts.push(`Hint: ${e.hint}`)
    super(parts.join(' — '))
    this.name = 'WarehouseQueryError'
    this.code = e?.code
    this.position = e?.position
  }
}

/**
 * Run one statement. `allowWrites` false (the default) applies the read-only
 * guard first; the caller is expected to ALSO pass a pool for a read-only
 * role, which is the real protection.
 */
export async function executeQuery(
  pool: pg.Pool,
  {
    query,
    parameters,
    allowWrites = false,
  }: {
    query: string
    parameters?: Record<string, unknown>
    allowWrites?: boolean
  },
): Promise<QueryOutput> {
  const sql = allowWrites ? query.trim().replace(/;\s*$/, '') : assertReadOnlySql(query)
  const { text, values } = bindNamedParameters(sql, parameters)
  let result: pg.QueryResult
  try {
    result = await pool.query({ text, values })
  } catch (error) {
    throw new WarehouseQueryError(error)
  }
  return {
    rows: (result.rows ?? []) as Array<Record<string, unknown>>,
    columns: (result.fields ?? []).map((f) => f.name),
    rowCount: result.rowCount ?? 0,
  }
}

// ─── ensureTable ──────────────────────────────────────────────────────────────

function columnDdl(column: ColumnDef): string {
  assertIdentifier(column.name)
  const base = PG_TYPES[column.type as ColumnType]
  if (!base) throw new Error(`Unknown column type ${String(column.type)}`)
  if (column.mode === 'REPEATED') return `${column.name} ${base}[]`
  return `${column.name} ${base}${column.mode === 'REQUIRED' ? ' not null' : ''}`
}

/** The `create table` statement `ensureTable` runs for a missing table. */
export function createTableSql({
  schemaName,
  tableName,
  columns,
  primaryKey,
  ifNotExists = true,
}: {
  schemaName: string
  tableName: string
  columns: ReadonlyArray<ColumnDef>
  primaryKey?: string
  ifNotExists?: boolean
}): string {
  assertIdentifier(schemaName)
  assertIdentifier(tableName)
  if (primaryKey && !columns.some((c) => c.name === primaryKey)) {
    throw new Error(`Primary key ${primaryKey} is not one of the columns`)
  }
  const lines = columns.map((c) => `  ${columnDdl(c)}`)
  if (primaryKey) lines.push(`  primary key (${assertIdentifier(primaryKey)})`)
  return (
    `create table ${ifNotExists ? 'if not exists ' : ''}${schemaName}.${tableName} (\n` +
    lines.join(',\n') +
    '\n)'
  )
}

/**
 * Create the schema and table if missing. With `reconcile`, also LOOSEN an
 * existing table to `columns`: add the columns it lacks (as nullable — a
 * REQUIRED column cannot be added to a table with rows) and drop NOT NULL
 * where the spec says NULLABLE. Never drops, retypes or tightens a column.
 * Returns the statements it ran (empty when everything already matched).
 *
 * Must be given an OWNER pool: this is DDL.
 */
export async function ensureTable(
  pool: pg.Pool,
  {
    schemaName,
    tableName,
    columns,
    primaryKey,
    forceRecreate = false,
    reconcile = false,
  }: {
    schemaName: string
    tableName: string
    columns: ReadonlyArray<ColumnDef>
    primaryKey?: string
    forceRecreate?: boolean
    reconcile?: boolean
  },
): Promise<Array<string>> {
  assertIdentifier(schemaName)
  assertIdentifier(tableName)
  const ran: Array<string> = []
  const client = await pool.connect()
  try {
    const run = async (sql: string) => {
      await client.query(sql)
      ran.push(sql)
    }
    const schemaExists = await client.query(
      'select 1 from information_schema.schemata where schema_name = $1',
      [schemaName],
    )
    if (schemaExists.rowCount === 0) {
      await run(`create schema if not exists ${schemaName}`)
    }
    if (forceRecreate) await run(`drop table if exists ${schemaName}.${tableName}`)

    const existing = await client.query(
      `select column_name, is_nullable
         from information_schema.columns
        where table_schema = $1 and table_name = $2`,
      [schemaName, tableName],
    )
    if (existing.rowCount === 0) {
      await run(createTableSql({ schemaName, tableName, columns, primaryKey }))
      return ran
    }
    if (!reconcile) return ran

    const have = new Map<string, boolean>(
      existing.rows.map((r: any) => [
        String(r.column_name),
        r.is_nullable === 'YES',
      ]),
    )
    for (const column of columns) {
      if (!have.has(column.name)) {
        // Always nullable on add: existing rows have no value for it.
        await run(
          `alter table ${schemaName}.${tableName} add column if not exists ` +
            columnDdl({ ...column, mode: column.mode === 'REPEATED' ? 'REPEATED' : 'NULLABLE' }),
        )
      } else if (column.mode === 'NULLABLE' && have.get(column.name) === false) {
        await run(
          `alter table ${schemaName}.${tableName} alter column ${column.name} drop not null`,
        )
      }
    }
    return ran
  } catch (error) {
    throw new WarehouseQueryError(error)
  } finally {
    client.release()
  }
}

// ─── ensureView ───────────────────────────────────────────────────────────────

/**
 * `create or replace view schema.view as <sql>`. The body goes through the
 * read-only guard. If the replacement changes the view's columns in a way
 * Postgres refuses (`create or replace` can only append columns), the view is
 * dropped and recreated in one transaction. OWNER pool.
 */
export async function ensureView(
  pool: pg.Pool,
  {
    schemaName,
    viewName,
    sql,
  }: { schemaName: string; viewName: string; sql: string },
): Promise<{ viewRef: string }> {
  assertIdentifier(schemaName)
  assertIdentifier(viewName)
  const body = assertReadOnlySql(sql)
  const viewRef = `${schemaName}.${viewName}`
  const client = await pool.connect()
  try {
    await client.query(`create schema if not exists ${schemaName}`)
    try {
      await client.query(`create or replace view ${viewRef} as ${body}`)
    } catch (error) {
      // 42P16 invalid_table_definition: columns renamed / removed / retyped.
      if ((error as { code?: string }).code !== '42P16') throw error
      await client.query('begin')
      try {
        await client.query(`drop view if exists ${viewRef}`)
        await client.query(`create view ${viewRef} as ${body}`)
        await client.query('commit')
      } catch (inner) {
        await client.query('rollback').catch(() => {})
        throw inner
      }
    }
    return { viewRef }
  } catch (error) {
    throw new WarehouseQueryError(error)
  } finally {
    client.release()
  }
}

// ─── Row writes ───────────────────────────────────────────────────────────────

type TypedColumn = { name: string; type: ColumnType }

function insertStatement({
  ref,
  columns,
  rows,
  startIndex = 1,
}: {
  ref: string
  columns: ReadonlyArray<TypedColumn>
  rows: ReadonlyArray<Record<string, unknown>>
  startIndex?: number
}): { text: string; values: Array<unknown> } {
  const values: Array<unknown> = []
  let index = startIndex
  const tuples = rows.map((row) => {
    const exprs = columns.map((column) => {
      const bound = sqlParam(column, row[column.name], index++)
      values.push(bound.value)
      return bound.expr
    })
    return `(${exprs.join(', ')})`
  })
  return {
    text: `insert into ${ref} (${columns.map((c) => c.name).join(', ')}) values ${tuples.join(', ')}`,
    values,
  }
}

function tableRefOf(schemaName: string, tableName: string): string {
  return `${assertIdentifier(schemaName)}.${assertIdentifier(tableName)}`
}

// Postgres caps a statement at 65,535 bind parameters.
const MAX_PARAMS = 60_000

function chunkRows<T>(rows: ReadonlyArray<T>, columnCount: number): Array<Array<T>> {
  const per = Math.max(1, Math.floor(MAX_PARAMS / Math.max(1, columnCount)))
  const out: Array<Array<T>> = []
  for (let i = 0; i < rows.length; i += per) out.push(rows.slice(i, i + per))
  return out
}

/**
 * Load rows into a table. `append` inserts; `truncate` and `replace` empty the
 * table first — all in one transaction, so a failed load leaves the table as
 * it was. Values use the contract representation (TIMESTAMP epoch ms or an
 * ISO string, DATE `YYYY-MM-DD`, JSON as text or as a value to serialise).
 * WRITER pool (`truncate`/`replace` use DELETE, which the writer may do).
 */
export async function loadRows(
  pool: pg.Pool,
  {
    schemaName,
    tableName,
    columns,
    rows,
    mode,
  }: {
    schemaName: string
    tableName: string
    columns: ReadonlyArray<ColumnDef>
    rows: ReadonlyArray<Record<string, unknown>>
    mode: 'append' | 'truncate' | 'replace'
  },
): Promise<{ rowsLoaded: number }> {
  const ref = tableRefOf(schemaName, tableName)
  const typed = columns.map((c) => {
    assertIdentifier(c.name)
    if (c.mode === 'REPEATED') {
      throw new Error(`loadRows: REPEATED column ${c.name} is not supported`)
    }
    return { name: c.name, type: c.type }
  })
  const normalised = rows.map((row) => {
    const out: Record<string, unknown> = {}
    for (const c of typed) {
      let value = row[c.name]
      if (value === undefined) value = null
      // Be liberal in what a loader hands over.
      if (value !== null && c.type === 'JSON' && typeof value !== 'string') {
        value = JSON.stringify(value)
      }
      if (value !== null && c.type === 'TIMESTAMP' && typeof value === 'string') {
        const ms = Date.parse(value)
        if (!Number.isNaN(ms)) value = ms
      }
      if (value instanceof Date) value = value.getTime()
      out[c.name] = value
    }
    return out
  })
  const client = await pool.connect()
  try {
    await client.query('begin')
    if (mode !== 'append') await client.query(`delete from ${ref}`)
    for (const chunk of chunkRows(normalised, typed.length)) {
      if (chunk.length === 0) continue
      await client.query(insertStatement({ ref, columns: typed, rows: chunk }))
    }
    await client.query('commit')
    return { rowsLoaded: rows.length }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw new WarehouseQueryError(error)
  } finally {
    client.release()
  }
}

/**
 * One write to one row of an app table.
 *
 * - `upsert` — `values` carries every column in `columns`; insert, or on a
 *   key conflict overwrite every non-key column.
 * - `patch` — `columns` is the SUBSET the write carries; insert (the rest
 *   NULL / default), or on conflict update only those columns.
 * - `delete` — remove the row with this key; `columns` / `values` unused.
 */
export type TableWrite = {
  schemaName: string
  tableName: string
  /** The key column. Must have a unique index (the primary key). */
  key: string
  keyValue: string
  op: 'upsert' | 'patch' | 'delete'
  columns: ReadonlyArray<TypedColumn>
  values: Record<string, unknown>
}

function writeStatement(write: TableWrite): { text: string; values: Array<unknown> } {
  const ref = tableRefOf(write.schemaName, write.tableName)
  const key = assertIdentifier(write.key)
  if (write.op === 'delete') {
    return { text: `delete from ${ref} where ${key} = $1`, values: [write.keyValue] }
  }
  for (const c of write.columns) assertIdentifier(c.name)
  if (!write.columns.some((c) => c.name === key)) {
    throw new Error(`${ref}: a write must carry its key column ${key}`)
  }
  if (String(write.values[key]) !== write.keyValue) {
    throw new Error(`${ref}: key value does not match the row's ${key}`)
  }
  const insert = insertStatement({
    ref,
    columns: write.columns,
    rows: [write.values],
  })
  const updates = write.columns
    .filter((c) => c.name !== key)
    .map((c) => `${c.name} = excluded.${c.name}`)
  return {
    text:
      `${insert.text} on conflict (${key}) do ` +
      (updates.length > 0 ? `update set ${updates.join(', ')}` : 'nothing'),
    values: insert.values,
  }
}

/**
 * Apply a group of writes in ONE transaction, in the order given
 * (parents first): all of them land or none does. WRITER pool.
 */
export async function applyWrites(
  pool: pg.Pool,
  writes: ReadonlyArray<TableWrite>,
): Promise<{ applied: number }> {
  if (writes.length === 0) return { applied: 0 }
  // Build every statement before opening the transaction, so a malformed
  // write fails without touching the database.
  const statements = writes.map(writeStatement)
  const client = await pool.connect()
  try {
    await client.query('begin')
    for (const statement of statements) await client.query(statement)
    await client.query('commit')
    return { applied: writes.length }
  } catch (error) {
    await client.query('rollback').catch(() => {})
    throw new WarehouseQueryError(error)
  } finally {
    client.release()
  }
}

/**
 * Upsert full rows into one table on `key`, in one transaction.
 * A convenience over `applyWrites` for loaders.
 */
export async function upsertRows(
  pool: pg.Pool,
  {
    schemaName,
    tableName,
    columns,
    key,
    rows,
  }: {
    schemaName: string
    tableName: string
    columns: ReadonlyArray<TypedColumn>
    key: string
    rows: ReadonlyArray<Record<string, unknown>>
  },
): Promise<{ rowsUpserted: number }> {
  const seen = new Set<string>()
  for (const row of rows) {
    const k = String(row[key])
    if (seen.has(k)) throw new Error(`upsertRows repeats the key ${key} = ${k}`)
    seen.add(k)
  }
  await applyWrites(
    pool,
    rows.map((values) => ({
      schemaName,
      tableName,
      key,
      keyValue: String(values[key]),
      op: 'upsert' as const,
      columns,
      values,
    })),
  )
  return { rowsUpserted: rows.length }
}
