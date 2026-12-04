// The ports the ingestion library runs against. The library is plain
// TypeScript for the default Convex runtime: it never imports an app's
// generated API. Whatever mounts it supplies these.

export type ColumnType =
  'STRING' | 'INTEGER' | 'FLOAT' | 'BOOLEAN' | 'TIMESTAMP' | 'DATE' | 'JSON'

export type ColumnDef = {
  name: string
  type: ColumnType
  mode: 'REQUIRED' | 'NULLABLE' | 'REPEATED'
}

export type QueryResult = {
  data: Array<Record<string, any>>
  columns: Array<string>
  rowCount: number
}

/**
 * The warehouse, as the writer and the dependency models need it. An app
 * implements this over its own warehouse actions (for Postgres:
 * `internal.dataWarehouse.{executeQuery, ensureTable, loadRows}`), so the
 * Node driver stays in the app and every call is a leaf call.
 */
export interface WarehousePort {
  /** One read-only statement. `@name` parameters. */
  executeQuery(args: {
    query: string
    parameters?: Record<string, unknown>
  }): Promise<QueryResult>
  /** Create the schema and table if missing; with `reconcile`, add missing columns. */
  ensureTable(args: {
    schemaName: string
    tableName: string
    columns: Array<ColumnDef>
    reconcile?: boolean
  }): Promise<unknown>
  /** Append rows. Each call must stay under the host's argument size limit. */
  loadRows(args: {
    schemaName: string
    tableName: string
    columns: Array<ColumnDef>
    rows: Array<Record<string, unknown>>
  }): Promise<{ rowsLoaded: number }>
}

/** What a source handler is handed in place of a Convex `ctx`. */
export interface HandlerContext {
  warehouse: WarehousePort
}

/** How a source integration finds its credential (the integrations block's `auth`). */
export type IntegrationAuth =
  | { kind: 'env'; envVar: string }
  | { kind: 'nango'; connectionId: string; providerConfigKey: string }
  | { kind: 'machine' }

export type SyncType =
  'initial' | 'incremental' | 'incremental_timestamp' | 'full_refresh'
