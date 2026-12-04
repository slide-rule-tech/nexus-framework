// Source types and interfaces for the ingestion system

import type { HandlerContext } from '../types'

/**
 * TypeScript interfaces for sync configuration (pure TS, no Convex dependencies)
 * These mirror the Convex validators in workflows/types.ts but use standard TS types
 */

/**
 * Complete sync configuration object containing all parameters needed for syncing
 */
export interface SyncConfig {
  source: {
    nangoConnection?: {
      nangoProviderConnectionId: string
      providerConfigKey: string
      /** Nango env (dev/prod) selecting the secret key; unset → default. */
      nangoEnvironment?: 'dev' | 'prod'
    }
    authToken?: string // Optional for Gadget sources (not needed)
    apiKey?: string // For non-Nango sources like Gadget
    config?: any
    models: string[] // Always part of the source
  }
  model: {
    modelType: string
  }
  streams: Array<{
    identifier: string
    metadata?: any
  }>
  dataWarehouse: {
    /** The warehouse integration's id (there is one warehouse; it selects nothing). */
    warehouseId: string
    type?: 'postgres' | 'bigquery' | 'snowflake' | 'redshift' | 'duckdb'
    /** Env-picked write schema/dataset. Targeted by writeRecordsToWarehouse. */
    writeSchema?: string
    /** Env-picked database (Snowflake/Redshift). */
    database?: string
  }
  connection: {
    connectionId: string
    namespace: string
  }
}

/**
 * Interface that all model handlers must implement.
 *
 * Handlers are plain functions for the default Convex runtime (`fetch`, no
 * Node APIs). The optional `ctx` parameter on `fetchRecords` /
 * `discoverStreams` gives a handler the warehouse for dependency-based syncs
 * (e.g. the workspace Gmail body handler reads message ids from a parent
 * landing table). Handlers that don't need warehouse access just ignore it.
 */
export interface ModelHandler {
  /**
   * The table name for this model in the data warehouse
   */
  tableName: string

  /**
   * The landing table for ONE stream, when a model's streams land in separate
   * tables rather than sharing the model's `tableName`.
   *
   * Google Sheets needs this: its streams are tabs picked at configuration
   * time, and a single table holding several tabs' column sets would be no use
   * to dbt. Returning null (or not implementing it) keeps the existing
   * behaviour — `source.config.tableNameByModel[modelType]`, else `tableName`.
   */
  tableNameForStream?(params: {
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: any }
  }): string | null

  /**
   * Fetch records for a specific stream (or all records if not streamable)
   * @param params - Parameters for fetching records
   * @returns Promise with records, pagination info, sync token, and completion status
   */
  fetchRecords(params: {
    /** Warehouse access for dependency models (`ctx.warehouse.executeQuery`). */
    ctx?: HandlerContext
    syncConfig: SyncConfig
    stream: {
      identifier: string
      metadata?: any
    }
    pageToken: string | null
    syncToken?: string | null // For incremental sync (historyId for Gmail, syncToken for Calendar)
    lastSyncTimestamp?: number | null // Timestamp of last sync attempt, for recovery when syncToken unavailable
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null // Token for next incremental sync
    hasMore: boolean
  }>

  /**
   * Discover streams for this model (only for streamable models)
   * @param params - Parameters for stream discovery
   * @returns Promise with array of discovered streams
   */
  discoverStreams?(params: {
    /** Warehouse access for dependency models (`ctx.warehouse.executeQuery`). */
    ctx?: HandlerContext
    syncConfig: SyncConfig
  }): Promise<
    Array<{
      streamIdentifier: string
      streamMetadata?: any
    }>
  >

  /**
   * Build API request (keep for testing)
   * @param pageToken - Token for pagination
   * @param syncToken - Token for incremental sync (not used in full refresh)
   * @param sourceConfig - Source configuration including lookback windows
   * @returns API request configuration
   */
  buildApiRequest(
    pageToken: string | null,
    syncToken: string | null,
    sourceConfig?: any,
  ): {
    endpoint: string
    params: Record<string, any>
  }

  /**
   * Retry a failed request (optional - only for handlers that support retry)
   * @param params.request - The serialized request blob from failedIngestionRequests.request
   * @param params.syncConfig - Current sync configuration (for fresh auth tokens, etc.)
   * @returns The record that was successfully fetched, or throws on failure
   */
  retryRequest?(params: { request: any; syncConfig: SyncConfig }): Promise<any>
}

/**
 * Configuration for a source's models
 */
export interface ModelConfig {
  modelType: string
  handler: ModelHandler
  executionOrder: number
  isStreamable: boolean
  dependsOn?: string[] // Array of model types this model depends on
  streamDiscovery?: 'warehouse' | 'api' // How to discover streams
  isFullRefreshOnly?: boolean // If true, skip this model on incremental syncs
}

/**
 * Configuration for an entire source
 */
export interface SourceConfig {
  sourceType: string
  models: ModelConfig[]
}

/**
 * Stream discovery result
 */
export interface StreamDiscoveryResult {
  streamIdentifier: string
  streamMetadata?: any
}

/**
 * Fetch records parameters
 */
export interface FetchRecordsParams {
  streamIdentifier?: string
  pageToken: string | null
  limit: number
  authToken: string
  sourceMetadata: string
  lookbackLimits?: {
    sync_lookback_token_limit?: string
    sync_lookback_timestamp_limit?: string
    sync_lookforward_timestamp?: string
  }
}

/**
 * Fetch records result
 */
export interface FetchRecordsResult {
  records: any[]
  nextPageToken: string | null
  hasMore: boolean
}

/**
 * Stream discovery parameters
 */
export interface StreamDiscoveryParams {
  authToken: string
  sourceMetadata: string
  warehouseClient: any
  warehouseConfig: any
}
