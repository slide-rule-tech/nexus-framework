// Run state: the state machine a sync engine drives, one small mutation per
// unit of work. Nothing here talks to a source or a warehouse — the engine
// (library code mounted in the app) does that between these calls, so every
// transition is a short transaction and a run can be resumed by any action
// from exactly where the last one stopped.
//
//   start ─► claimWork ─► discover ─► setStreams ─┐
//               ▲                                 │
//               └──── recordPage / failStream ◄───┘   … until claimWork
//                                                     returns `finished`.

import { v } from 'convex/values'

import type { Doc, Id } from './_generated/dataModel'
import { mutation, query, type MutationCtx } from './_generated/server'
import {
  runStatusValidator,
  streamStatusValidator,
  syncTypeValidator,
} from './schema'

/** A stream that needs more pages than this is a loop, not a sync. */
const MAX_PAGES_PER_STREAM = 1000
const MAX_ERROR_CHARS = 2000

const runSummaryValidator = v.object({
  runId: v.string(),
  pipeline: v.string(),
  status: runStatusValidator,
  trigger: v.string(),
  models: v.array(v.string()),
  startedAt: v.number(),
  heartbeatAt: v.number(),
  completedAt: v.optional(v.number()),
  recordsProcessed: v.number(),
  streamsTotal: v.number(),
  streamsCompleted: v.number(),
  streamsFailed: v.number(),
  modelsFailed: v.array(v.string()),
  errorMessage: v.optional(v.string()),
})

const batchSummaryValidator = v.object({
  batchId: v.string(),
  trigger: v.string(),
  status: v.union(v.literal('running'), v.literal('completed')),
  startedAt: v.number(),
  completedAt: v.optional(v.number()),
  context: v.optional(v.any()),
  runs: v.array(runSummaryValidator),
  notStarted: v.array(v.object({ pipeline: v.string(), reason: v.string() })),
})

function toRunSummary(run: Doc<'runs'>) {
  return {
    runId: run._id as string,
    pipeline: run.pipeline,
    status: run.status,
    trigger: run.trigger,
    models: run.models,
    startedAt: run.startedAt,
    heartbeatAt: run.heartbeatAt,
    completedAt: run.completedAt,
    recordsProcessed: run.recordsProcessed,
    streamsTotal: run.streamsTotal,
    streamsCompleted: run.streamsCompleted,
    streamsFailed: run.streamsFailed,
    modelsFailed: run.modelsFailed,
    errorMessage: run.errorMessage,
  }
}

function clip(message: string): string {
  return message.length > MAX_ERROR_CHARS
    ? `${message.slice(0, MAX_ERROR_CHARS)}…`
    : message
}

async function requireRun(ctx: MutationCtx, runId: string): Promise<Doc<'runs'>> {
  const id = ctx.db.normalizeId('runs', runId)
  const run = id ? await ctx.db.get(id) : null
  if (!run) throw new Error(`No ingestion run ${runId}`)
  return run
}

async function batchSummary(ctx: MutationCtx, batch: Doc<'batches'>) {
  const runs: Array<ReturnType<typeof toRunSummary>> = []
  for (const runId of batch.runIds) {
    const run = await ctx.db.get(runId)
    if (run) runs.push(toRunSummary(run))
  }
  return {
    batchId: batch._id as string,
    trigger: batch.trigger,
    status: batch.status,
    startedAt: batch.startedAt,
    completedAt: batch.completedAt,
    context: batch.context,
    runs,
    notStarted: batch.notStarted,
  }
}

/**
 * Close every running batch whose runs are now all terminal. Called whenever
 * a run reaches a terminal status; returns the batches that just finished so
 * the caller can raise its "batch finished" event exactly once.
 */
async function closeFinishedBatches(ctx: MutationCtx) {
  const finished: Array<Awaited<ReturnType<typeof batchSummary>>> = []
  const open = await ctx.db
    .query('batches')
    .withIndex('by_status', (q) => q.eq('status', 'running'))
    .collect()
  for (const batch of open) {
    let allTerminal = true
    for (const runId of batch.runIds) {
      const run = await ctx.db.get(runId)
      if (run && run.status === 'running') {
        allTerminal = false
        break
      }
    }
    if (!allTerminal) continue
    await ctx.db.patch(batch._id, { status: 'completed', completedAt: Date.now() })
    finished.push(await batchSummary(ctx, (await ctx.db.get(batch._id))!))
  }
  return finished
}

/** Mark a run terminal from what its streams did; returns the final document. */
async function finalizeRun(ctx: MutationCtx, run: Doc<'runs'>): Promise<Doc<'runs'>> {
  const failed = run.streamsFailed > 0 || run.modelsFailed.length > 0
  let errorMessage: string | undefined
  if (failed) {
    const errors = await ctx.db
      .query('errors')
      .withIndex('by_run', (q) => q.eq('runId', run._id))
      .take(50)
    const lines = errors
      .filter((e) => e.level !== 'request')
      .slice(0, 5)
      .map((e) =>
        [e.modelType, e.streamId && e.streamId !== 'default' ? e.streamId : null]
          .filter(Boolean)
          .join(' / ')
          .concat(': ', e.message),
      )
    errorMessage = clip(
      `${run.streamsFailed} stream(s) and ${run.modelsFailed.length} model(s) failed` +
        (lines.length > 0 ? ` — ${lines.join(' | ')}` : ''),
    )
  }
  const now = Date.now()
  await ctx.db.patch(run._id, {
    status: failed ? 'failed' : 'completed',
    completedAt: now,
    heartbeatAt: now,
    errorMessage,
  })
  return (await ctx.db.get(run._id))!
}

/** Whether the pipeline has ever completed a run (an "incremental" pipeline). */
export const hasCompletedRun = query({
  args: { pipeline: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { pipeline }) => {
    const run = await ctx.db
      .query('runs')
      .withIndex('by_pipeline_status', (q) =>
        q.eq('pipeline', pipeline).eq('status', 'completed'),
      )
      .first()
    return run !== null
  },
})

/**
 * Start a run of a pipeline. ONE live run per pipeline: if one is already
 * running, its id comes back with `attached: true` and nothing is created.
 * A paused or unknown pipeline throws.
 */
export const start = mutation({
  args: {
    pipeline: v.string(),
    trigger: v.string(),
    /** The models to sync, already in execution order. */
    models: v.array(v.string()),
    forceFullRefresh: v.optional(v.boolean()),
    pageSize: v.number(),
  },
  returns: v.object({ runId: v.string(), attached: v.boolean() }),
  handler: async (ctx, args) => {
    const pipeline = await ctx.db
      .query('pipelines')
      .withIndex('by_name', (q) => q.eq('name', args.pipeline))
      .unique()
    if (!pipeline) throw new Error(`No pipeline named "${args.pipeline}"`)
    if (!pipeline.isActive) {
      throw new Error(
        `Pipeline "${args.pipeline}" is paused (isActive: false); refusing to start a run`,
      )
    }
    const live = await ctx.db
      .query('runs')
      .withIndex('by_pipeline_status', (q) =>
        q.eq('pipeline', args.pipeline).eq('status', 'running'),
      )
      .first()
    if (live) return { runId: live._id as string, attached: true }

    const now = Date.now()
    const runId = await ctx.db.insert('runs', {
      pipeline: args.pipeline,
      status: 'running',
      trigger: args.trigger,
      models: args.models,
      modelIndex: 0,
      phase: 'discover',
      forceFullRefresh: args.forceFullRefresh === true,
      pageSize: args.pageSize,
      startedAt: now,
      heartbeatAt: now,
      recordsProcessed: 0,
      streamsTotal: 0,
      streamsCompleted: 0,
      streamsFailed: 0,
      modelsFailed: [],
    })
    return { runId: runId as string, attached: false }
  },
})

const streamWorkValidator = v.object({
  streamRunId: v.string(),
  streamId: v.string(),
  metadata: v.optional(v.any()),
  syncType: syncTypeValidator,
  syncToken: v.union(v.string(), v.null()),
  lastSyncTimestamp: v.union(v.number(), v.null()),
  pageToken: v.union(v.string(), v.null()),
  pagesProcessed: v.number(),
})

/**
 * The next unit of work for a run, and a heartbeat.
 *
 *   `discover` — list the streams of `modelType`, then call `setStreams`
 *                (or `failModel`).
 *   `stream`   — fetch and land the next page of this stream, then call
 *                `recordPage` (or `failStream`). A stream handed out for the
 *                first time is given its starting cursor here.
 *   `finished` — every model is done; the run has just been marked terminal.
 *                `batches` lists any "run all" batch this completed.
 *   `stopped`  — the run is no longer running (cancelled, expired, finished
 *                earlier). Stop.
 */
export const claimWork = mutation({
  args: { runId: v.string() },
  returns: v.union(
    v.object({ kind: v.literal('stopped'), status: runStatusValidator }),
    v.object({
      kind: v.literal('discover'),
      modelType: v.string(),
      forceFullRefresh: v.boolean(),
      pageSize: v.number(),
    }),
    v.object({
      kind: v.literal('stream'),
      modelType: v.string(),
      pageSize: v.number(),
      stream: streamWorkValidator,
    }),
    v.object({
      kind: v.literal('finished'),
      run: runSummaryValidator,
      batches: v.array(batchSummaryValidator),
    }),
  ),
  handler: async (ctx, { runId }) => {
    let run = await requireRun(ctx, runId)
    if (run.status !== 'running') {
      return { kind: 'stopped' as const, status: run.status }
    }
    await ctx.db.patch(run._id, { heartbeatAt: Date.now() })

    // Bounded by the number of models: each pass either returns work or
    // closes the current model and moves to the next.
    for (;;) {
      if (run.modelIndex >= run.models.length) {
        const final = await finalizeRun(ctx, run)
        return {
          kind: 'finished' as const,
          run: toRunSummary(final),
          batches: await closeFinishedBatches(ctx),
        }
      }
      const modelType = run.models[run.modelIndex]
      if (run.phase === 'discover') {
        return {
          kind: 'discover' as const,
          modelType,
          forceFullRefresh: run.forceFullRefresh,
          pageSize: run.pageSize,
        }
      }

      const next =
        (await ctx.db
          .query('streamRuns')
          .withIndex('by_run_model', (q) =>
            q.eq('runId', run._id).eq('modelType', modelType).eq('status', 'running'),
          )
          .first()) ??
        (await ctx.db
          .query('streamRuns')
          .withIndex('by_run_model', (q) =>
            q.eq('runId', run._id).eq('modelType', modelType).eq('status', 'pending'),
          )
          .first())

      if (next) {
        let stream = next
        if (stream.status === 'pending') {
          // First hand-out: fix the cursor this stream run starts from.
          const cursor = await ctx.db
            .query('cursors')
            .withIndex('by_stream', (q) =>
              q
                .eq('pipeline', run.pipeline)
                .eq('modelType', modelType)
                .eq('streamId', stream.streamId),
            )
            .unique()
          let syncToken: string | undefined
          let lastSyncTimestamp: number | undefined
          let syncType: Doc<'streamRuns'>['syncType']
          if (run.forceFullRefresh) {
            // Ignore the token AND the timestamp, so handlers re-read in full.
            syncType = 'full_refresh'
          } else {
            syncToken = cursor?.syncToken
            lastSyncTimestamp = cursor?.lastSyncStartedAt
            syncType = syncToken
              ? 'incremental'
              : lastSyncTimestamp
                ? 'incremental_timestamp'
                : 'initial'
          }
          await ctx.db.patch(stream._id, {
            status: 'running',
            startedAt: Date.now(),
            syncType,
            syncToken,
            lastSyncTimestamp,
          })
          stream = (await ctx.db.get(stream._id))!
        }
        return {
          kind: 'stream' as const,
          modelType,
          pageSize: run.pageSize,
          stream: {
            streamRunId: stream._id as string,
            streamId: stream.streamId,
            metadata: stream.streamMetadata,
            syncType: stream.syncType ?? 'initial',
            syncToken: stream.syncToken ?? null,
            lastSyncTimestamp: stream.lastSyncTimestamp ?? null,
            pageToken: stream.pageToken ?? null,
            pagesProcessed: stream.pagesProcessed,
          },
        }
      }

      // No stream left for this model: close it and move on.
      const failedStream = await ctx.db
        .query('streamRuns')
        .withIndex('by_run_model', (q) =>
          q.eq('runId', run._id).eq('modelType', modelType).eq('status', 'failed'),
        )
        .first()
      await ctx.db.patch(run._id, {
        modelIndex: run.modelIndex + 1,
        phase: 'discover',
        modelsFailed:
          failedStream && !run.modelsFailed.includes(modelType)
            ? [...run.modelsFailed, modelType]
            : run.modelsFailed,
      })
      run = (await ctx.db.get(run._id))!
    }
  },
})

/** Record the streams discovered for the run's current model. */
export const setStreams = mutation({
  args: {
    runId: v.string(),
    modelType: v.string(),
    streams: v.array(
      v.object({ identifier: v.string(), metadata: v.optional(v.any()) }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { runId, modelType, streams }) => {
    const run = await requireRun(ctx, runId)
    if (run.status !== 'running') return null
    if (run.models[run.modelIndex] !== modelType || run.phase !== 'discover') {
      // A replayed call for a model already past discovery: nothing to do.
      return null
    }
    const seen = new Set<string>()
    for (const stream of streams) {
      if (seen.has(stream.identifier)) continue
      seen.add(stream.identifier)
      await ctx.db.insert('streamRuns', {
        runId: run._id,
        pipeline: run.pipeline,
        modelType,
        streamId: stream.identifier,
        streamMetadata: stream.metadata,
        status: 'pending',
        recordsProcessed: 0,
        pagesProcessed: 0,
        skippedRequests: 0,
      })
    }
    await ctx.db.patch(run._id, {
      phase: 'streams',
      streamsTotal: run.streamsTotal + seen.size,
      heartbeatAt: Date.now(),
    })
    return null
  },
})

/** The run's current model could not start (stream discovery failed). */
export const failModel = mutation({
  args: { runId: v.string(), modelType: v.string(), message: v.string() },
  returns: v.null(),
  handler: async (ctx, { runId, modelType, message }) => {
    const run = await requireRun(ctx, runId)
    if (run.status !== 'running') return null
    if (run.models[run.modelIndex] !== modelType) return null
    await ctx.db.insert('errors', {
      pipeline: run.pipeline,
      runId: run._id,
      level: 'model',
      modelType,
      message: clip(message),
      at: Date.now(),
    })
    await ctx.db.patch(run._id, {
      modelIndex: run.modelIndex + 1,
      phase: 'discover',
      modelsFailed: run.modelsFailed.includes(modelType)
        ? run.modelsFailed
        : [...run.modelsFailed, modelType],
      heartbeatAt: Date.now(),
    })
    return null
  },
})

/**
 * One page of a stream has been landed. With a `nextPageToken` the stream
 * continues; without one it completes and its cursor moves:
 * `syncToken` to the highest token any page reported (the previous token is
 * kept when none was), `lastSyncStartedAt` to when this stream run began.
 */
export const recordPage = mutation({
  args: {
    streamRunId: v.string(),
    recordsWritten: v.number(),
    nextPageToken: v.union(v.string(), v.null()),
    nextSyncToken: v.union(v.string(), v.null()),
    skippedRequests: v.optional(v.number()),
    /** Skipped requests worth showing someone, already formatted. */
    warnings: v.optional(v.array(v.string())),
  },
  returns: v.object({ done: v.boolean(), stopped: v.boolean() }),
  handler: async (ctx, args) => {
    const id = ctx.db.normalizeId('streamRuns', args.streamRunId)
    const stream = id ? await ctx.db.get(id) : null
    if (!stream) throw new Error(`No stream run ${args.streamRunId}`)
    const run = await ctx.db.get(stream.runId)
    if (!run || run.status !== 'running' || stream.status !== 'running') {
      return { done: true, stopped: true }
    }
    const now = Date.now()

    // Gmail's historyId is numeric and the newest page carries the highest,
    // so keep the MAX across pages; a non-numeric token (a sheet watermark,
    // a calendar syncToken) is simply the latest one reported.
    let nextSyncToken = stream.nextSyncToken
    if (args.nextSyncToken) {
      if (!nextSyncToken) {
        nextSyncToken = args.nextSyncToken
      } else {
        try {
          if (BigInt(args.nextSyncToken) > BigInt(nextSyncToken)) {
            nextSyncToken = args.nextSyncToken
          }
        } catch {
          nextSyncToken = args.nextSyncToken
        }
      }
    }

    for (const warning of (args.warnings ?? []).slice(0, 20)) {
      await ctx.db.insert('errors', {
        pipeline: run.pipeline,
        runId: run._id,
        level: 'request',
        modelType: stream.modelType,
        streamId: stream.streamId,
        message: clip(warning),
        at: now,
      })
    }

    const pagesProcessed = stream.pagesProcessed + 1
    const recordsProcessed = stream.recordsProcessed + args.recordsWritten
    const skippedRequests = stream.skippedRequests + (args.skippedRequests ?? 0)
    await ctx.db.patch(run._id, {
      recordsProcessed: run.recordsProcessed + args.recordsWritten,
      heartbeatAt: now,
    })

    if (args.nextPageToken && pagesProcessed >= MAX_PAGES_PER_STREAM) {
      const message = `Reached the ${MAX_PAGES_PER_STREAM}-page limit for one stream run; stopping rather than looping`
      await ctx.db.patch(stream._id, {
        status: 'failed',
        completedAt: now,
        pagesProcessed,
        recordsProcessed,
        skippedRequests,
        nextSyncToken,
        errorMessage: message,
      })
      await ctx.db.insert('errors', {
        pipeline: run.pipeline,
        runId: run._id,
        level: 'stream',
        modelType: stream.modelType,
        streamId: stream.streamId,
        message,
        at: now,
      })
      await ctx.db.patch(run._id, { streamsFailed: run.streamsFailed + 1 })
      return { done: true, stopped: false }
    }

    if (args.nextPageToken) {
      await ctx.db.patch(stream._id, {
        pageToken: args.nextPageToken,
        pagesProcessed,
        recordsProcessed,
        skippedRequests,
        nextSyncToken,
      })
      return { done: false, stopped: false }
    }

    await ctx.db.patch(stream._id, {
      status: 'completed',
      completedAt: now,
      pageToken: undefined,
      pagesProcessed,
      recordsProcessed,
      skippedRequests,
      nextSyncToken,
    })
    await ctx.db.patch(run._id, { streamsCompleted: run.streamsCompleted + 1 })

    const cursor = await ctx.db
      .query('cursors')
      .withIndex('by_stream', (q) =>
        q
          .eq('pipeline', stream.pipeline)
          .eq('modelType', stream.modelType)
          .eq('streamId', stream.streamId),
      )
      .unique()
    const fields = {
      pipeline: stream.pipeline,
      modelType: stream.modelType,
      streamId: stream.streamId,
      syncToken: nextSyncToken ?? cursor?.syncToken,
      lastSyncStartedAt: stream.startedAt ?? now,
      lastCompletedAt: now,
      origin: 'run' as const,
      lastStreamRunId: stream._id as string,
      updatedAt: now,
    }
    if (cursor) await ctx.db.replace(cursor._id, fields)
    else await ctx.db.insert('cursors', fields)
    return { done: true, stopped: false }
  },
})

/** A stream failed. Its cursor does not move; the run carries on. */
export const failStream = mutation({
  args: { streamRunId: v.string(), message: v.string() },
  returns: v.null(),
  handler: async (ctx, { streamRunId, message }) => {
    const id = ctx.db.normalizeId('streamRuns', streamRunId)
    const stream = id ? await ctx.db.get(id) : null
    if (!stream) throw new Error(`No stream run ${streamRunId}`)
    if (stream.status !== 'running' && stream.status !== 'pending') return null
    const run = await ctx.db.get(stream.runId)
    const now = Date.now()
    await ctx.db.patch(stream._id, {
      status: 'failed',
      completedAt: now,
      errorMessage: clip(message),
    })
    await ctx.db.insert('errors', {
      pipeline: stream.pipeline,
      runId: stream.runId,
      level: 'stream',
      modelType: stream.modelType,
      streamId: stream.streamId,
      message: clip(message),
      at: now,
    })
    if (run && run.status === 'running') {
      await ctx.db.patch(run._id, {
        streamsFailed: run.streamsFailed + 1,
        heartbeatAt: now,
      })
    }
    return null
  },
})

/** Stop the unfinished streams of a run that is being ended from outside. */
async function closeOpenStreams(
  ctx: MutationCtx,
  runId: Id<'runs'>,
  status: 'failed' | 'cancelled',
  message: string,
): Promise<number> {
  const streams = await ctx.db
    .query('streamRuns')
    .withIndex('by_run', (q) => q.eq('runId', runId))
    .collect()
  let closed = 0
  for (const stream of streams) {
    if (stream.status !== 'running' && stream.status !== 'pending') continue
    await ctx.db.patch(stream._id, {
      // A stream that never started was not a failure of its own.
      status: stream.status === 'pending' ? 'cancelled' : status,
      completedAt: Date.now(),
      errorMessage: message,
    })
    closed++
  }
  return closed
}

/** Cancel a running run. The engine stops at its next `claimWork`. */
export const cancel = mutation({
  args: { runId: v.string(), reason: v.optional(v.string()) },
  returns: v.object({
    cancelled: v.boolean(),
    batches: v.array(batchSummaryValidator),
  }),
  handler: async (ctx, { runId, reason }) => {
    const run = await requireRun(ctx, runId)
    if (run.status !== 'running') return { cancelled: false, batches: [] }
    const message = reason ?? 'Cancelled'
    await closeOpenStreams(ctx, run._id, 'cancelled', message)
    const now = Date.now()
    await ctx.db.patch(run._id, {
      status: 'cancelled',
      completedAt: now,
      errorMessage: message,
    })
    return { cancelled: true, batches: await closeFinishedBatches(ctx) }
  },
})

/**
 * End a running run as failed, from outside — the engine could not go on
 * (its pipeline was removed, the state port kept failing).
 */
export const abort = mutation({
  args: { runId: v.string(), message: v.string() },
  returns: v.object({
    aborted: v.boolean(),
    batches: v.array(batchSummaryValidator),
  }),
  handler: async (ctx, { runId, message }) => {
    const run = await requireRun(ctx, runId)
    if (run.status !== 'running') return { aborted: false, batches: [] }
    await closeOpenStreams(ctx, run._id, 'failed', clip(message))
    await ctx.db.insert('errors', {
      pipeline: run.pipeline,
      runId: run._id,
      level: 'run',
      message: clip(message),
      at: Date.now(),
    })
    await ctx.db.patch(run._id, {
      status: 'failed',
      completedAt: Date.now(),
      errorMessage: clip(message),
    })
    return { aborted: true, batches: await closeFinishedBatches(ctx) }
  },
})

/**
 * The watchdog: fail every run whose heartbeat is older than `staleMs`. Such
 * a run has no action driving it any more (it died or timed out), and because
 * `start` attaches to a running run, leaving it would block its pipeline for
 * good. Cursors are untouched, so the next run resumes from the last stream
 * that completed.
 */
export const expireStale = mutation({
  args: { staleMs: v.number() },
  returns: v.object({
    expired: v.array(runSummaryValidator),
    batches: v.array(batchSummaryValidator),
  }),
  handler: async (ctx, { staleMs }) => {
    const cutoff = Date.now() - staleMs
    const stale = await ctx.db
      .query('runs')
      .withIndex('by_status', (q) =>
        q.eq('status', 'running').lt('heartbeatAt', cutoff),
      )
      .take(50)
    const expired: Array<ReturnType<typeof toRunSummary>> = []
    for (const run of stale) {
      const minutes = Math.round((Date.now() - run.heartbeatAt) / 60_000)
      const message =
        `No progress for ${minutes} minutes: the action driving this run died or timed out, ` +
        `so the watchdog ended it. Cursors are unchanged; the next run resumes from them.`
      await closeOpenStreams(ctx, run._id, 'failed', message)
      await ctx.db.insert('errors', {
        pipeline: run.pipeline,
        runId: run._id,
        level: 'run',
        message,
        at: Date.now(),
      })
      await ctx.db.patch(run._id, {
        status: 'failed',
        completedAt: Date.now(),
        errorMessage: message,
      })
      expired.push(toRunSummary((await ctx.db.get(run._id))!))
    }
    return {
      expired,
      batches: expired.length > 0 ? await closeFinishedBatches(ctx) : [],
    }
  },
})

/**
 * Group runs into a batch that finishes when all of them have. If they are
 * all terminal already, the batch is returned completed.
 */
export const createBatch = mutation({
  args: {
    trigger: v.string(),
    runIds: v.array(v.string()),
    notStarted: v.array(v.object({ pipeline: v.string(), reason: v.string() })),
    /** Anything the caller wants back when the batch finishes. */
    context: v.optional(v.any()),
  },
  returns: batchSummaryValidator,
  handler: async (ctx, args) => {
    const runIds: Array<Id<'runs'>> = []
    for (const runId of args.runIds) {
      const id = ctx.db.normalizeId('runs', runId)
      if (id && !runIds.includes(id)) runIds.push(id)
    }
    const batchId = await ctx.db.insert('batches', {
      trigger: args.trigger,
      status: 'running',
      runIds,
      notStarted: args.notStarted,
      context: args.context,
      startedAt: Date.now(),
    })
    const finished = await closeFinishedBatches(ctx)
    const mine = finished.find((b) => b.batchId === (batchId as string))
    return mine ?? (await batchSummary(ctx, (await ctx.db.get(batchId))!))
  },
})

export const getBatch = query({
  args: { batchId: v.string() },
  returns: v.union(batchSummaryValidator, v.null()),
  handler: async (ctx, { batchId }) => {
    const id = ctx.db.normalizeId('batches', batchId)
    const batch = id ? await ctx.db.get(id) : null
    if (!batch) return null
    const runs: Array<ReturnType<typeof toRunSummary>> = []
    for (const runId of batch.runIds) {
      const run = await ctx.db.get(runId)
      if (run) runs.push(toRunSummary(run))
    }
    return {
      batchId: batch._id as string,
      trigger: batch.trigger,
      status: batch.status,
      startedAt: batch.startedAt,
      completedAt: batch.completedAt,
    context: batch.context,
      runs,
      notStarted: batch.notStarted,
    }
  },
})

/** Recent runs, newest first, optionally of one pipeline. */
export const list = query({
  args: { pipeline: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.array(runSummaryValidator),
  handler: async (ctx, { pipeline, limit }) => {
    const take = Math.min(Math.max(limit ?? 20, 1), 200)
    const docs =
      pipeline === undefined
        ? await ctx.db.query('runs').order('desc').take(take)
        : await ctx.db
            .query('runs')
            .withIndex('by_pipeline', (q) => q.eq('pipeline', pipeline))
            .order('desc')
            .take(take)
    return docs.map(toRunSummary)
  },
})

const streamRunValidator = v.object({
  streamRunId: v.string(),
  modelType: v.string(),
  streamId: v.string(),
  status: streamStatusValidator,
  syncType: v.optional(syncTypeValidator),
  syncToken: v.optional(v.string()),
  lastSyncTimestamp: v.optional(v.number()),
  nextSyncToken: v.optional(v.string()),
  recordsProcessed: v.number(),
  pagesProcessed: v.number(),
  skippedRequests: v.number(),
  startedAt: v.optional(v.number()),
  completedAt: v.optional(v.number()),
  errorMessage: v.optional(v.string()),
})

/** One run with its streams. */
export const get = query({
  args: { runId: v.string() },
  returns: v.union(
    v.object({ run: runSummaryValidator, streams: v.array(streamRunValidator) }),
    v.null(),
  ),
  handler: async (ctx, { runId }) => {
    const id = ctx.db.normalizeId('runs', runId)
    const run = id ? await ctx.db.get(id) : null
    if (!run) return null
    const streams = await ctx.db
      .query('streamRuns')
      .withIndex('by_run', (q) => q.eq('runId', run._id))
      .collect()
    return {
      run: toRunSummary(run),
      streams: streams.map((s) => ({
        streamRunId: s._id as string,
        modelType: s.modelType,
        streamId: s.streamId,
        status: s.status,
        syncType: s.syncType,
        syncToken: s.syncToken,
        lastSyncTimestamp: s.lastSyncTimestamp,
        nextSyncToken: s.nextSyncToken,
        recordsProcessed: s.recordsProcessed,
        pagesProcessed: s.pagesProcessed,
        skippedRequests: s.skippedRequests,
        startedAt: s.startedAt,
        completedAt: s.completedAt,
        errorMessage: s.errorMessage,
      })),
    }
  },
})

/** Recent errors, newest first, optionally of one pipeline. */
export const listErrors = query({
  args: { pipeline: v.optional(v.string()), limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      pipeline: v.string(),
      runId: v.optional(v.string()),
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
    }),
  ),
  handler: async (ctx, { pipeline, limit }) => {
    const take = Math.min(Math.max(limit ?? 50, 1), 500)
    const docs =
      pipeline === undefined
        ? await ctx.db.query('errors').order('desc').take(take)
        : await ctx.db
            .query('errors')
            .withIndex('by_pipeline', (q) => q.eq('pipeline', pipeline))
            .order('desc')
            .take(take)
    return docs.map((e) => ({
      pipeline: e.pipeline,
      runId: e.runId as string | undefined,
      level: e.level,
      modelType: e.modelType,
      streamId: e.streamId,
      message: e.message,
      at: e.at,
    }))
  },
})
