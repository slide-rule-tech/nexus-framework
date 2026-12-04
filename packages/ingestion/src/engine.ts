// The sync engine: drives one run of one pipeline, a unit of work at a time,
// for as long as its time budget lasts.
//
// It replaces the monorepo's three nested workflows (source → model → stream,
// on `@convex-dev/workflow`) with one loop over the run state the component
// keeps. The semantics are the monorepo's:
//
//   * a model's streams are discovered when the model starts
//     (`handler.discoverStreams`, or one `default` stream);
//   * a stream starts from its cursor — the source's sync token when there is
//     one, else the start time of its last completed sync, else nothing
//     (`initial`); a forced full refresh ignores both;
//   * each page is fetched, transformed and APPENDED, then recorded; the
//     cursor moves only when the stream completes;
//   * one failed stream fails its model and the run, but the other streams
//     and models still run.
//
// What differs:
//
//   * models run one after another in `executionOrder`, and streams one after
//     another (the monorepo spawned them concurrently). A model that reads
//     another model's landed rows therefore sees this run's rows too.
//   * an empty page with a `nextPageToken` continues. The monorepo's
//     `syncPage` dropped the token on any empty page; for Gmail's
//     `history.list` that could end a stream early and still advance the
//     historyId past unread pages.
//   * the run is resumable by design: all progress is in the component, so
//     `runStep` can stop when its budget is spent and be called again.
//
// Runtime: default Convex runtime (`fetch`, WebCrypto). The only Node code a
// run reaches is the app's warehouse actions, behind `WarehousePort`.

import { getModelConfig } from './sources/registry'
import type { ModelHandler, SyncConfig } from './sources/types'
import type { IntegrationAuth, SyncType, WarehousePort } from './types'
import { createLandingWriter, transformRecords, type LandingWriter } from './writer'

/** Records asked for per page when neither the run nor the pipeline says. */
export const DEFAULT_PAGE_SIZE = 250

/** Attempts at one page before its stream is failed. */
const PAGE_ATTEMPTS = 3

export type PipelineDefinition = {
  name: string
  sourceIntegration: string
  warehouseIntegration: string
  sourceType: string
  namespace: string
  models: Array<string>
  config: any
}

export type SourceIntegration = {
  id: string
  name: string
  type: string
  auth: IntegrationAuth
  settings: any
  status: 'active' | 'disabled' | 'error'
}

export type RunSummary = {
  runId: string
  pipeline: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  trigger: string
  models: Array<string>
  startedAt: number
  heartbeatAt: number
  completedAt?: number
  recordsProcessed: number
  streamsTotal: number
  streamsCompleted: number
  streamsFailed: number
  modelsFailed: Array<string>
  errorMessage?: string
}

export type BatchSummary = {
  batchId: string
  trigger: string
  status: 'running' | 'completed'
  startedAt: number
  completedAt?: number
  /** Whatever the caller attached when it created the batch. */
  context?: any
  runs: Array<RunSummary>
  notStarted: Array<{ pipeline: string; reason: string }>
}

export type StreamWork = {
  streamRunId: string
  streamId: string
  metadata?: any
  syncType: SyncType
  syncToken: string | null
  lastSyncTimestamp: number | null
  pageToken: string | null
  pagesProcessed: number
}

export type Work =
  | { kind: 'stopped'; status: RunSummary['status'] }
  | { kind: 'discover'; modelType: string; forceFullRefresh: boolean; pageSize: number }
  | { kind: 'stream'; modelType: string; pageSize: number; stream: StreamWork }
  | { kind: 'finished'; run: RunSummary; batches: Array<BatchSummary> }

/**
 * The run state, as the engine needs it. An app implements this over the
 * ingestion component's `runs.*` functions.
 */
export interface RunStatePort {
  claimWork(args: { runId: string }): Promise<Work>
  setStreams(args: {
    runId: string
    modelType: string
    streams: Array<{ identifier: string; metadata?: any }>
  }): Promise<void>
  failModel(args: { runId: string; modelType: string; message: string }): Promise<void>
  recordPage(args: {
    streamRunId: string
    recordsWritten: number
    nextPageToken: string | null
    nextSyncToken: string | null
    skippedRequests?: number
    warnings?: Array<string>
  }): Promise<{ done: boolean; stopped: boolean }>
  failStream(args: { streamRunId: string; message: string }): Promise<void>
}

export type StepResult =
  /** Budget spent with work left: call `runStep` again. */
  | { kind: 'continue' }
  /** The run reached a terminal status in this step. */
  | { kind: 'finished'; run: RunSummary; batches: Array<BatchSummary> }
  /** The run had already stopped (cancelled, expired, finished earlier). */
  | { kind: 'stopped'; status: RunSummary['status'] }

/** A readable one-line message for whatever was thrown. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const data = (error as any).data
    if (typeof data === 'string' && data.length > 0) return data
    return error.message || error.name
  }
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

/**
 * Errors a retry cannot fix: a bad or revoked credential, a missing
 * permission, a wrong id, a misconfigured pipeline. Failing these on the
 * first attempt keeps a bad credential from costing three slow tries per
 * stream.
 */
function isPermanent(message: string): boolean {
  if (/rateLimitExceeded|Quota exceeded|RATE_LIMIT_EXCEEDED|userRateLimit/i.test(message)) {
    return false
  }
  return (
    /\bstatus=(400|401|403|404)\b/.test(message) ||
    /\b(401|403)\b.*(unauthori[sz]ed|forbidden|invalid|permission)/i.test(message) ||
    /invalid_grant|unauthorized_client|unknown_connection|is not set on this deployment/i.test(
      message,
    ) ||
    /requires source|requires sourceConfig|Missing required metadata|Unknown source type/i.test(
      message,
    )
  )
}

/**
 * A Nango failure names an endpoint and a status, not which credential was
 * used. Say which integration and connection it was, so "Failed to get
 * connection" or a 401 points at the row to fix.
 */
function withSourceHint(message: string, integration: SourceIntegration): string {
  if (integration.auth.kind !== 'nango' || !/nango/i.test(message)) return message
  return (
    `${message.trimEnd()} [integration "${integration.name}": Nango connection ` +
    `${integration.auth.connectionId}, provider config ${integration.auth.providerConfigKey}]`
  )
}

export function buildSyncConfig({
  pipeline,
  integration,
  warehouseId,
  modelType,
}: {
  pipeline: PipelineDefinition
  integration: SourceIntegration
  warehouseId: string
  modelType: string
}): SyncConfig {
  return {
    source: {
      ...(integration.auth.kind === 'nango'
        ? {
            nangoConnection: {
              nangoProviderConnectionId: integration.auth.connectionId,
              providerConfigKey: integration.auth.providerConfigKey,
            },
          }
        : {}),
      config: pipeline.config ?? {},
      models: pipeline.models,
    },
    model: { modelType },
    streams: [],
    dataWarehouse: { warehouseId, type: 'postgres' },
    connection: { connectionId: pipeline.name, namespace: pipeline.namespace },
  }
}

/** The `_connection_id` landed rows carry: the source's own connection id. */
export function landedConnectionId(
  pipeline: PipelineDefinition,
  integration: SourceIntegration,
): string {
  return integration.auth.kind === 'nango'
    ? integration.auth.connectionId
    : pipeline.name
}

async function discover({
  handler,
  syncConfig,
  warehouse,
}: {
  handler: ModelHandler
  syncConfig: SyncConfig
  warehouse: WarehousePort
}): Promise<Array<{ identifier: string; metadata?: any }>> {
  if (!handler.discoverStreams) return [{ identifier: 'default' }]
  const streams = await handler.discoverStreams({ ctx: { warehouse }, syncConfig })
  return streams.map((s) => ({
    identifier: s.streamIdentifier,
    metadata: s.streamMetadata,
  }))
}

/** Fetch one page and land it. Returns what `recordPage` needs. */
async function syncPage({
  handler,
  syncConfig,
  pipeline,
  integration,
  warehouse,
  writer,
  stream,
  pageSize,
}: {
  handler: ModelHandler
  syncConfig: SyncConfig
  pipeline: PipelineDefinition
  integration: SourceIntegration
  warehouse: WarehousePort
  writer: LandingWriter
  stream: StreamWork
  pageSize: number
}): Promise<{
  recordsWritten: number
  nextPageToken: string | null
  nextSyncToken: string | null
  skippedRequests: number
  warnings: Array<string>
}> {
  const streamRef = { identifier: stream.streamId, metadata: stream.metadata }
  const result = (await handler.fetchRecords({
    ctx: { warehouse },
    syncConfig,
    stream: streamRef,
    pageToken: stream.pageToken,
    syncToken: stream.syncToken,
    lastSyncTimestamp: stream.lastSyncTimestamp,
    limit: pageSize,
  })) as Awaited<ReturnType<ModelHandler['fetchRecords']>> & {
    failedRequests?: Array<{ messageId?: string; error?: string; endpoint?: string }>
  }

  const failed = result.failedRequests ?? []
  const warnings = failed.slice(0, 5).map(
    (f) =>
      `Skipped ${f.endpoint ?? 'a request'}${f.messageId ? ` (message ${f.messageId})` : ''}: ${
        f.error ?? 'unknown error'
      }`,
  )

  let recordsWritten = 0
  if (result.records.length > 0) {
    const tableOverride = (pipeline.config as any)?.tableNameByModel?.[
      syncConfig.model.modelType
    ]
    const tableName: string =
      handler.tableNameForStream?.({ syncConfig, stream: streamRef }) ||
      tableOverride ||
      handler.tableName
    recordsWritten = await writer.write({
      schemaName: pipeline.namespace,
      tableName,
      rows: transformRecords({
        records: result.records,
        connectionId: landedConnectionId(pipeline, integration),
        streamId: stream.streamId,
        streamSyncId: stream.streamRunId,
        // Multi-account sources name the mailbox in the stream's metadata.
        account: stream.metadata?.userEmail || null,
      }),
    })
  }

  return {
    recordsWritten,
    nextPageToken: result.nextPageToken || null,
    nextSyncToken: result.nextSyncToken || null,
    skippedRequests: failed.length,
    warnings,
  }
}

/**
 * Work a run until it finishes or `budgetMs` is spent.
 *
 * The budget is checked BEFORE each unit of work, so a step overruns by at
 * most one page. Keep it well under the host's action time limit (Convex:
 * ten minutes): the default leaves room for one slow page.
 *
 * Nothing thrown by a source or the warehouse escapes: a page that keeps
 * failing fails its stream, a discovery that fails fails its model, and the
 * run goes on. Only a failure of the state port itself propagates.
 */
export async function runStep({
  runId,
  pipeline,
  integration,
  warehouseId,
  state,
  warehouse,
  budgetMs = 4 * 60 * 1000,
  now = () => Date.now(),
  log = (message: string) => console.log(message),
}: {
  runId: string
  pipeline: PipelineDefinition
  /** The pipeline's source integration, or the reason it cannot be used. */
  integration: SourceIntegration | { unavailable: string }
  warehouseId: string
  state: RunStatePort
  warehouse: WarehousePort
  budgetMs?: number
  now?: () => number
  log?: (message: string) => void
}): Promise<StepResult> {
  const deadline = now() + budgetMs
  const writer = createLandingWriter(warehouse)

  for (;;) {
    const work = await state.claimWork({ runId })
    if (work.kind === 'stopped') return { kind: 'stopped', status: work.status }
    if (work.kind === 'finished') {
      log(
        `[ingestion] ${pipeline.name}: run ${runId} ${work.run.status} — ` +
          `${work.run.recordsProcessed} records, ${work.run.streamsCompleted}/${work.run.streamsTotal} streams` +
          (work.run.errorMessage ? ` — ${work.run.errorMessage}` : ''),
      )
      return { kind: 'finished', run: work.run, batches: work.batches }
    }

    const modelType = work.modelType
    if ('unavailable' in integration) {
      // Nothing can be read without the source; fail each model in turn so
      // the run ends `failed` with a message that says why.
      if (work.kind === 'discover') {
        await state.failModel({ runId, modelType, message: integration.unavailable })
      } else {
        await state.failStream({
          streamRunId: work.stream.streamRunId,
          message: integration.unavailable,
        })
      }
      continue
    }

    let handler: ModelHandler
    try {
      handler = getModelConfig({ sourceType: pipeline.sourceType, modelType }).handler
    } catch (error) {
      const message = describeError(error)
      if (work.kind === 'discover') {
        await state.failModel({ runId, modelType, message })
      } else {
        await state.failStream({ streamRunId: work.stream.streamRunId, message })
      }
      continue
    }
    const syncConfig = buildSyncConfig({ pipeline, integration, warehouseId, modelType })

    if (work.kind === 'discover') {
      try {
        const streams = await discover({ handler, syncConfig, warehouse })
        log(`[ingestion] ${pipeline.name} / ${modelType}: ${streams.length} stream(s)`)
        await state.setStreams({ runId, modelType, streams })
      } catch (error) {
        const message = `Stream discovery failed: ${withSourceHint(describeError(error), integration)}`
        log(`[ingestion] ${pipeline.name} / ${modelType}: ${message}`)
        await state.failModel({ runId, modelType, message })
      }
    } else {
      const stream = work.stream
      let attempt = 0
      for (;;) {
        attempt++
        try {
          const page = await syncPage({
            handler,
            syncConfig,
            pipeline,
            integration,
            warehouse,
            writer,
            stream,
            pageSize: work.pageSize,
          })
          const recorded = await state.recordPage({
            streamRunId: stream.streamRunId,
            ...page,
          })
          log(
            `[ingestion] ${pipeline.name} / ${modelType} / ${stream.streamId}: page ${
              stream.pagesProcessed + 1
            } (${stream.syncType}) wrote ${page.recordsWritten}` +
              (recorded.done ? ', stream done' : ''),
          )
          break
        } catch (error) {
          const message = withSourceHint(describeError(error), integration)
          if (attempt >= PAGE_ATTEMPTS || isPermanent(message)) {
            log(
              `[ingestion] ${pipeline.name} / ${modelType} / ${stream.streamId}: failed — ${message}`,
            )
            await state.failStream({ streamRunId: stream.streamRunId, message })
            break
          }
          // Replay-safe: the only side effect of a page is an append, and
          // dbt keeps the latest row per key.
          await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** (attempt - 1)))
        }
      }
    }

    if (now() >= deadline) return { kind: 'continue' }
  }
}
