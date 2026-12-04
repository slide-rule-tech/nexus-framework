import { v } from 'convex/values'

import type { Doc } from './_generated/dataModel'
import { mutation, query } from './_generated/server'
import { scheduleValidator } from './schema'

export const pipelineValidator = v.object({
  id: v.string(),
  name: v.string(),
  description: v.optional(v.string()),
  sourceIntegration: v.string(),
  warehouseIntegration: v.string(),
  sourceType: v.string(),
  namespace: v.string(),
  models: v.array(v.string()),
  config: v.any(),
  isActive: v.boolean(),
  schedule: scheduleValidator,
  pageSize: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
})

export function toPipeline(doc: Doc<'pipelines'>) {
  const { _id, _creationTime, ...rest } = doc
  return { id: _id as string, ...rest }
}

const NAME_RE = /^[a-z][a-z0-9_-]*$/
const SCHEMA_RE = /^[a-z_][a-z0-9_]*$/

/** Every pipeline, by name. */
export const list = query({
  args: {},
  returns: v.array(pipelineValidator),
  handler: async (ctx) => {
    const docs = await ctx.db.query('pipelines').collect()
    return docs.map(toPipeline).sort((a, b) => a.name.localeCompare(b.name))
  },
})

/** One pipeline by name, or null. */
export const get = query({
  args: { name: v.string() },
  returns: v.union(pipelineValidator, v.null()),
  handler: async (ctx, { name }) => {
    const doc = await ctx.db
      .query('pipelines')
      .withIndex('by_name', (q) => q.eq('name', name))
      .unique()
    return doc ? toPipeline(doc) : null
  },
})

/**
 * Create the pipeline `name`, or replace its definition. Cursors and run
 * history are keyed by name and are left alone, so re-seeding a changed
 * definition never resets where a stream is.
 */
export const upsert = mutation({
  args: {
    name: v.string(),
    description: v.optional(v.string()),
    sourceIntegration: v.string(),
    warehouseIntegration: v.string(),
    sourceType: v.string(),
    namespace: v.string(),
    models: v.array(v.string()),
    config: v.optional(v.any()),
    isActive: v.optional(v.boolean()),
    schedule: v.optional(scheduleValidator),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({ pipeline: pipelineValidator, created: v.boolean() }),
  handler: async (ctx, args) => {
    if (!NAME_RE.test(args.name)) {
      throw new Error(
        `Pipeline name "${args.name}" must be lower-case letters, digits, "-" or "_"`,
      )
    }
    if (!SCHEMA_RE.test(args.namespace)) {
      throw new Error(
        `Pipeline "${args.name}": namespace "${args.namespace}" is not a plain schema name`,
      )
    }
    if (args.models.length === 0) {
      throw new Error(`Pipeline "${args.name}" lists no models to sync`)
    }
    const now = Date.now()
    const existing = await ctx.db
      .query('pipelines')
      .withIndex('by_name', (q) => q.eq('name', args.name))
      .unique()
    const fields = {
      name: args.name,
      description: args.description,
      sourceIntegration: args.sourceIntegration,
      warehouseIntegration: args.warehouseIntegration,
      sourceType: args.sourceType,
      namespace: args.namespace,
      models: args.models,
      config: args.config ?? {},
      pageSize: args.pageSize,
    }
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...fields,
        // A re-seed must not silently re-enable a pipeline someone paused.
        isActive: args.isActive ?? existing.isActive,
        schedule: args.schedule ?? existing.schedule,
        updatedAt: now,
      })
      return { pipeline: toPipeline((await ctx.db.get(existing._id))!), created: false }
    }
    const id = await ctx.db.insert('pipelines', {
      ...fields,
      isActive: args.isActive ?? true,
      schedule: args.schedule ?? 'nightly',
      createdAt: now,
      updatedAt: now,
    })
    return { pipeline: toPipeline((await ctx.db.get(id))!), created: true }
  },
})

/** Pause or resume a pipeline. A paused pipeline refuses to start a run. */
export const setActive = mutation({
  args: { name: v.string(), isActive: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { name, isActive }) => {
    const doc = await ctx.db
      .query('pipelines')
      .withIndex('by_name', (q) => q.eq('name', name))
      .unique()
    if (!doc) throw new Error(`No pipeline named "${name}"`)
    await ctx.db.patch(doc._id, { isActive, updatedAt: Date.now() })
    return null
  },
})

const cursorValidator = v.object({
  pipeline: v.string(),
  modelType: v.string(),
  streamId: v.string(),
  syncToken: v.optional(v.string()),
  lastSyncStartedAt: v.optional(v.number()),
  lastCompletedAt: v.optional(v.number()),
  origin: v.union(v.literal('seed'), v.literal('run')),
  lastStreamRunId: v.optional(v.string()),
  note: v.optional(v.string()),
  updatedAt: v.number(),
})

/** The stored cursors, optionally for one pipeline. */
export const listCursors = query({
  args: { pipeline: v.optional(v.string()) },
  returns: v.array(cursorValidator),
  handler: async (ctx, { pipeline }) => {
    const docs =
      pipeline === undefined
        ? await ctx.db.query('cursors').collect()
        : await ctx.db
            .query('cursors')
            .withIndex('by_stream', (q) => q.eq('pipeline', pipeline))
            .collect()
    return docs.map(({ _id, _creationTime, ...rest }) => rest)
  },
})

/**
 * Seed cursors — where each stream's FIRST run here should start. By default
 * a cursor that already exists is left alone (`skipped`): once a run has
 * moved it, a re-seed must not drag it back. `overwrite` replaces it.
 */
export const seedCursors = mutation({
  args: {
    cursors: v.array(
      v.object({
        pipeline: v.string(),
        modelType: v.string(),
        streamId: v.string(),
        syncToken: v.optional(v.string()),
        lastSyncStartedAt: v.optional(v.number()),
        note: v.optional(v.string()),
      }),
    ),
    overwrite: v.optional(v.boolean()),
  },
  returns: v.object({ created: v.number(), updated: v.number(), skipped: v.number() }),
  handler: async (ctx, { cursors, overwrite }) => {
    let created = 0
    let updated = 0
    let skipped = 0
    const now = Date.now()
    for (const cursor of cursors) {
      const existing = await ctx.db
        .query('cursors')
        .withIndex('by_stream', (q) =>
          q
            .eq('pipeline', cursor.pipeline)
            .eq('modelType', cursor.modelType)
            .eq('streamId', cursor.streamId),
        )
        .unique()
      if (existing && !overwrite) {
        skipped++
        continue
      }
      const fields = {
        ...cursor,
        origin: 'seed' as const,
        lastCompletedAt: undefined,
        lastStreamRunId: undefined,
        updatedAt: now,
      }
      if (existing) {
        await ctx.db.replace(existing._id, fields)
        updated++
      } else {
        await ctx.db.insert('cursors', fields)
        created++
      }
    }
    return { created, updated, skipped }
  },
})
