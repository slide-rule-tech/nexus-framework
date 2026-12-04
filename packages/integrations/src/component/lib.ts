import { v } from 'convex/values'

import type { Doc } from './_generated/dataModel'
import { mutation, query } from './_generated/server'
import { authValidator, statusValidator } from './schema'

const integrationValidator = v.object({
  id: v.string(),
  name: v.string(),
  type: v.string(),
  auth: authValidator,
  settings: v.any(),
  status: statusValidator,
  createdAt: v.number(),
  updatedAt: v.number(),
})

function toIntegration(doc: Doc<'integrations'>) {
  return {
    id: doc._id as string,
    name: doc.name,
    type: doc.type,
    auth: doc.auth,
    settings: doc.settings,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  }
}

const NAME_RE = /^[a-z][a-z0-9_-]*$/

/** Every integration, optionally only those of one `type`, by name. */
export const list = query({
  args: { type: v.optional(v.string()) },
  returns: v.array(integrationValidator),
  handler: async (ctx, { type }) => {
    const docs =
      type === undefined
        ? await ctx.db.query('integrations').collect()
        : await ctx.db
            .query('integrations')
            .withIndex('by_type', (q) => q.eq('type', type))
            .collect()
    return docs.map(toIntegration).sort((a, b) => a.name.localeCompare(b.name))
  },
})

/** One integration by name, or null. */
export const get = query({
  args: { name: v.string() },
  returns: v.union(integrationValidator, v.null()),
  handler: async (ctx, { name }) => {
    const doc = await ctx.db
      .query('integrations')
      .withIndex('by_name', (q) => q.eq('name', name))
      .unique()
    return doc ? toIntegration(doc) : null
  },
})

/**
 * Create the integration `name`, or update it. On update, omitted fields keep
 * their stored value; the id never changes, so callers may hold it.
 */
export const upsert = mutation({
  args: {
    name: v.string(),
    type: v.string(),
    auth: authValidator,
    settings: v.optional(v.any()),
    status: v.optional(statusValidator),
  },
  returns: integrationValidator,
  handler: async (ctx, args) => {
    if (!NAME_RE.test(args.name)) {
      throw new Error(
        `Integration name "${args.name}" must be lower-case letters, digits, "-" or "_"`,
      )
    }
    const now = Date.now()
    const existing = await ctx.db
      .query('integrations')
      .withIndex('by_name', (q) => q.eq('name', args.name))
      .unique()
    if (existing) {
      await ctx.db.patch(existing._id, {
        type: args.type,
        auth: args.auth,
        settings: args.settings === undefined ? existing.settings : args.settings,
        status: args.status ?? existing.status,
        updatedAt: now,
      })
      return toIntegration((await ctx.db.get(existing._id))!)
    }
    const id = await ctx.db.insert('integrations', {
      name: args.name,
      type: args.type,
      auth: args.auth,
      settings: args.settings ?? {},
      status: args.status ?? 'active',
      createdAt: now,
      updatedAt: now,
    })
    return toIntegration((await ctx.db.get(id))!)
  },
})

/** Set an integration's status (e.g. `error` after a failed credential check). */
export const setStatus = mutation({
  args: { name: v.string(), status: statusValidator },
  returns: v.null(),
  handler: async (ctx, { name, status }) => {
    const doc = await ctx.db
      .query('integrations')
      .withIndex('by_name', (q) => q.eq('name', name))
      .unique()
    if (!doc) throw new Error(`No integration named "${name}"`)
    await ctx.db.patch(doc._id, { status, updatedAt: Date.now() })
    return null
  },
})

/** Remove an integration. Returns whether there was one. */
export const remove = mutation({
  args: { name: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { name }) => {
    const doc = await ctx.db
      .query('integrations')
      .withIndex('by_name', (q) => q.eq('name', name))
      .unique()
    if (!doc) return false
    await ctx.db.delete(doc._id)
    return true
  },
})
