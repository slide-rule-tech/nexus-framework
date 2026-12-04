// The landing-table writer: source records → rows → the warehouse.
//
// Same responsibilities as the monorepo's BigQuery path
// (`workflows/syncUtils.ts` + `warehouse/bigquery.ts`): every landing table
// has the same seven columns, every write is an APPEND, and dbt deduplicates
// by natural key on the latest `_ingested_at`. That makes a replayed page
// harmless — the same rows land again with a newer `_ingested_at` and
// collapse downstream — so the engine may retry a page freely.
//
// What is Postgres-specific:
//   * `_raw_record` / `_sync_metadata` are `jsonb`, which cannot hold a NUL
//     character; `\u0000` is stripped from every string before the row is
//     built (the BigQuery → Postgres copy did the same to historic rows).
//   * `jsonb` normalises key order and whitespace, so a landed record is
//     equal to the source record as JSON, not byte for byte.

import type { ColumnDef, WarehousePort } from './types'
import { utf8ByteLength } from './lib/bytes'

/** The seven columns of every landing table, as BigQuery had them. */
export const STANDARD_TABLE_SCHEMA: { fields: Array<ColumnDef> } = {
  fields: [
    { name: '_ingested_at', type: 'TIMESTAMP', mode: 'REQUIRED' },
    { name: '_connection_id', type: 'STRING', mode: 'REQUIRED' },
    // Stream identifier (a mailbox, a Notion database id, `default`, …)
    { name: '_stream_id', type: 'STRING', mode: 'REQUIRED' },
    { name: '_raw_record', type: 'JSON', mode: 'REQUIRED' },
    // The stream run that wrote the row, for audit/tracing
    { name: '_sync_id', type: 'STRING', mode: 'NULLABLE' },
    // Account/user identifier for multi-account sources (a mailbox address)
    { name: '_account', type: 'STRING', mode: 'NULLABLE' },
    { name: '_sync_metadata', type: 'JSON', mode: 'NULLABLE' },
  ],
}

export type LandingRow = {
  _ingested_at: string
  _connection_id: string
  _stream_id: string
  _sync_id: string | null
  _account: string | null
  _raw_record: string
  _sync_metadata: string | null
}

/** JSON text with every NUL character removed from strings and keys. */
export function toJsonbText(value: unknown): string {
  const text = JSON.stringify(value, (_key, v) =>
    typeof v === 'string' && v.includes('\u0000') ? v.replace(/\u0000/g, '') : v,
  )
  // A NUL inside an object KEY is not seen by the replacer; it can only
  // survive as the six-character escape, preceded by an even number of
  // backslashes. Rare enough to pay for a second pass only when present.
  if (text === undefined) return 'null'
  if (!text.includes('\\u0000')) return text
  return text.replace(/((?:^|[^\\])(?:\\\\)*)\\u0000/g, '$1')
}

/** Source records → landing rows, all stamped with one `_ingested_at`. */
export function transformRecords({
  records,
  connectionId,
  streamId,
  streamSyncId,
  account,
  syncMetadata,
  ingestedAt = new Date().toISOString(),
}: {
  records: ReadonlyArray<unknown>
  /** The source's connection id — the Nango connection id for a Nango source. */
  connectionId: string
  streamId: string
  streamSyncId?: string | null
  account?: string | null
  syncMetadata?: unknown
  ingestedAt?: string
}): Array<LandingRow> {
  return records.map((record) => ({
    _ingested_at: ingestedAt,
    _connection_id: connectionId,
    _stream_id: streamId,
    _sync_id: streamSyncId || null,
    _account: account || null,
    _raw_record: toJsonbText(record),
    _sync_metadata: syncMetadata ? toJsonbText(syncMetadata) : null,
  }))
}

/**
 * Convex caps an action's arguments (about 8 MiB) and any array at 8,192
 * elements, and each `loadRows` call is an action call. The monorepo's
 * budget, kept: 2,000 rows or 3 MiB of JSON per batch, whichever comes first.
 * A single row over the byte budget still ships alone.
 */
export const LOAD_BATCH_MAX_ROWS = 2000
export const LOAD_BATCH_MAX_BYTES = 3 * 1024 * 1024

export function chunkRowsForLoad<T>({
  rows,
  maxRows = LOAD_BATCH_MAX_ROWS,
  maxBytes = LOAD_BATCH_MAX_BYTES,
}: {
  rows: ReadonlyArray<T>
  maxRows?: number
  maxBytes?: number
}): Array<Array<T>> {
  const batches: Array<Array<T>> = []
  let current: Array<T> = []
  let currentBytes = 0
  for (const row of rows) {
    const rowBytes = utf8ByteLength(JSON.stringify(row) ?? '')
    const wouldOverflow =
      current.length > 0 &&
      (current.length >= maxRows || currentBytes + rowBytes > maxBytes)
    if (wouldOverflow) {
      batches.push(current)
      current = []
      currentBytes = 0
    }
    current.push(row)
    currentBytes += rowBytes
  }
  if (current.length > 0) batches.push(current)
  return batches
}

const IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/

/**
 * A writer bound to one warehouse for the life of one action. It remembers
 * which tables it has ensured, so a stream of many pages pays for
 * `ensureTable` once.
 */
export function createLandingWriter(warehouse: WarehousePort) {
  const ensured = new Set<string>()
  return {
    /**
     * Append rows to `schema.table`, creating the schema/table — and, on an
     * existing table, any of the seven standard columns it lacks — first.
     * Returns the number of rows written.
     */
    async write({
      schemaName,
      tableName,
      rows,
    }: {
      schemaName: string
      tableName: string
      rows: ReadonlyArray<LandingRow>
    }): Promise<number> {
      if (!IDENTIFIER_RE.test(schemaName) || !IDENTIFIER_RE.test(tableName)) {
        throw new Error(
          `Landing table ${schemaName}.${tableName} is not a plain lower-case identifier pair`,
        )
      }
      const key = `${schemaName}.${tableName}`
      if (!ensured.has(key)) {
        await warehouse.ensureTable({
          schemaName,
          tableName,
          columns: STANDARD_TABLE_SCHEMA.fields,
          // Additive only: adds a missing standard column, never drops,
          // retypes or tightens one.
          reconcile: true,
        })
        ensured.add(key)
      }
      let written = 0
      for (const batch of chunkRowsForLoad({ rows })) {
        const result = await warehouse.loadRows({
          schemaName,
          tableName,
          columns: STANDARD_TABLE_SCHEMA.fields,
          rows: batch,
        })
        written += result.rowsLoaded
      }
      return written
    },
  }
}

export type LandingWriter = ReturnType<typeof createLandingWriter>

/**
 * The newest stored value of a JSON field in a landing table, per stream —
 * the Postgres counterpart of the monorepo's `getLastCursorFromBigQuery`,
 * used to seed cursors from rows that are already landed. `numeric` compares
 * the values as numbers (a Gmail historyId), otherwise as text (an ISO
 * watermark). Returns one entry per `_stream_id`.
 */
export async function readLandedCursors({
  warehouse,
  schemaName,
  tableName,
  connectionId,
  field,
  numeric = false,
}: {
  warehouse: WarehousePort
  schemaName: string
  tableName: string
  connectionId: string
  /** A top-level key of `_raw_record`, or null to read only `_ingested_at`. */
  field: string | null
  numeric?: boolean
}): Promise<
  Array<{ streamId: string; value: string | null; lastIngestedAt: string | null }>
> {
  if (!IDENTIFIER_RE.test(schemaName) || !IDENTIFIER_RE.test(tableName)) {
    throw new Error(`Not a landing table name: ${schemaName}.${tableName}`)
  }
  if (field !== null && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) {
    throw new Error(`Not a plain record field: ${field}`)
  }
  const exists = await warehouse.executeQuery({
    query: `select 1 as present from information_schema.tables
             where table_schema = @schemaName and table_name = @tableName`,
    parameters: { schemaName, tableName },
  })
  if (exists.data.length === 0) return []
  const valueExpr =
    field === null
      ? 'null::text'
      : numeric
        ? `max((_raw_record->>'${field}')::numeric)
             filter (where _raw_record->>'${field}' ~ '^[0-9]+$')::text`
        : `max(_raw_record->>'${field}' collate "C")`
  const result = await warehouse.executeQuery({
    query: `
      select _stream_id as stream_id,
             ${valueExpr} as value,
             max(_ingested_at) as last_ingested_at
        from ${schemaName}.${tableName}
       where _connection_id = @connectionId
       group by _stream_id
       order by _stream_id collate "C"
    `,
    parameters: { connectionId },
  })
  return result.data.map((row) => ({
    streamId: String(row.stream_id),
    value: row.value === null || row.value === undefined ? null : String(row.value),
    lastIngestedAt: row.last_ingested_at ? String(row.last_ingested_at) : null,
  }))
}
