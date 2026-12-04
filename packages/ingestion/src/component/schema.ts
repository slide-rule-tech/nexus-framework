import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export const runStatusValidator = v.union(
  v.literal('running'),
  v.literal('completed'),
  v.literal('failed'),
  v.literal('cancelled'),
)

export const streamStatusValidator = v.union(
  v.literal('pending'),
  v.literal('running'),
  v.literal('completed'),
  v.literal('failed'),
  v.literal('cancelled'),
)

export const syncTypeValidator = v.union(
  v.literal('initial'),
  v.literal('incremental'),
  v.literal('incremental_timestamp'),
  v.literal('full_refresh'),
)

export const scheduleValidator = v.union(v.literal('nightly'), v.literal('manual'))

export default defineSchema({
  /**
   * A pipeline: one source integration read into one warehouse integration.
   * Both are NAMES in the integrations block; this component never sees a
   * credential, an org or a user.
   */
  pipelines: defineTable({
    /** Unique handle, e.g. `tiller`. */
    name: v.string(),
    description: v.optional(v.string()),
    /** Name of the source integration (integrations block). */
    sourceIntegration: v.string(),
    /** Name of the warehouse integration (integrations block). */
    warehouseIntegration: v.string(),
    /** Key into the source registry: `notion`, `tiller`, `gmail`, … */
    sourceType: v.string(),
    /** Landing schema in the warehouse. */
    namespace: v.string(),
    /** Model types to sync, e.g. `TillerTransactions`. */
    models: v.array(v.string()),
    /** Non-secret source settings (spreadsheet id, lookback floor, …). */
    config: v.any(),
    isActive: v.boolean(),
    /** `nightly` pipelines are what "run all" starts. */
    schedule: scheduleValidator,
    /** Records asked for per page; the engine default applies when unset. */
    pageSize: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_name', ['name']),

  /**
   * Where the next run of one stream starts. `syncToken` is the source's own
   * cursor (a Gmail historyId, a sheet watermark); `lastSyncStartedAt` is when
   * the last COMPLETED sync of the stream began — the floor for sources with
   * no token, and the recovery floor when a token has expired.
   */
  cursors: defineTable({
    pipeline: v.string(),
    modelType: v.string(),
    streamId: v.string(),
    syncToken: v.optional(v.string()),
    lastSyncStartedAt: v.optional(v.number()),
    lastCompletedAt: v.optional(v.number()),
    /** `seed` until a run has completed the stream here. */
    origin: v.union(v.literal('seed'), v.literal('run')),
    lastStreamRunId: v.optional(v.string()),
    note: v.optional(v.string()),
    updatedAt: v.number(),
  }).index('by_stream', ['pipeline', 'modelType', 'streamId']),

  /** One run of one pipeline: its models, in order, each with its streams. */
  runs: defineTable({
    pipeline: v.string(),
    status: runStatusValidator,
    /** Who started it: `manual`, `cron`, `run-all`, … */
    trigger: v.string(),
    /** Models this run syncs, in execution order. */
    models: v.array(v.string()),
    /** Index into `models` of the model being worked. */
    modelIndex: v.number(),
    /** `discover`: the current model's streams are not listed yet. */
    phase: v.union(v.literal('discover'), v.literal('streams')),
    forceFullRefresh: v.boolean(),
    pageSize: v.number(),
    startedAt: v.number(),
    /** Touched on every unit of work; the watchdog reads it. */
    heartbeatAt: v.number(),
    completedAt: v.optional(v.number()),
    recordsProcessed: v.number(),
    streamsTotal: v.number(),
    streamsCompleted: v.number(),
    streamsFailed: v.number(),
    modelsFailed: v.array(v.string()),
    errorMessage: v.optional(v.string()),
  })
    .index('by_pipeline_status', ['pipeline', 'status'])
    .index('by_pipeline', ['pipeline', 'startedAt'])
    .index('by_status', ['status', 'heartbeatAt']),

  /**
   * One stream of one model within a run. Its `_id` is the `_sync_id` written
   * on every landed row, so a row traces back to the run that wrote it.
   */
  streamRuns: defineTable({
    runId: v.id('runs'),
    pipeline: v.string(),
    modelType: v.string(),
    streamId: v.string(),
    streamMetadata: v.optional(v.any()),
    status: streamStatusValidator,
    syncType: v.optional(syncTypeValidator),
    /** The cursor this stream run started from (fixed for the whole run). */
    syncToken: v.optional(v.string()),
    lastSyncTimestamp: v.optional(v.number()),
    /** The next page to fetch; unset before the first page. */
    pageToken: v.optional(v.string()),
    /** The cursor to store when the stream completes (max across pages). */
    nextSyncToken: v.optional(v.string()),
    recordsProcessed: v.number(),
    pagesProcessed: v.number(),
    /** Requests a handler skipped (a deleted message, …): not failures. */
    skippedRequests: v.number(),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    errorMessage: v.optional(v.string()),
  })
    .index('by_run_model', ['runId', 'modelType', 'status'])
    .index('by_run', ['runId']),

  /** Readable failures, newest first per pipeline. */
  errors: defineTable({
    pipeline: v.string(),
    runId: v.optional(v.id('runs')),
    level: v.union(
      v.literal('run'),
      v.literal('model'),
      v.literal('stream'),
      v.literal('request'),
    ),
    modelType: v.optional(v.string()),
    streamId: v.optional(v.string()),
    message: v.string(),
    at: v.number(),
  })
    .index('by_pipeline', ['pipeline', 'at'])
    .index('by_run', ['runId']),

  /** "Run all, then report": a set of runs that finish together. */
  batches: defineTable({
    trigger: v.string(),
    status: v.union(v.literal('running'), v.literal('completed')),
    runIds: v.array(v.id('runs')),
    /** Opaque to the block: handed back on the batch's summary when it finishes. */
    context: v.optional(v.any()),
    /** Pipelines that could not be started at all, with the reason. */
    notStarted: v.array(v.object({ pipeline: v.string(), reason: v.string() })),
    startedAt: v.number(),
    completedAt: v.optional(v.number()),
  }).index('by_status', ['status', 'startedAt']),
})
