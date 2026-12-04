import { defineSchema, defineTable } from 'convex/server'
import { v } from 'convex/values'

export const authValidator = v.union(
  v.object({ kind: v.literal('env'), envVar: v.string() }),
  v.object({
    kind: v.literal('nango'),
    connectionId: v.string(),
    providerConfigKey: v.string(),
  }),
  v.object({ kind: v.literal('machine') }),
)

export const statusValidator = v.union(
  v.literal('active'),
  v.literal('disabled'),
  v.literal('error'),
)

export default defineSchema({
  integrations: defineTable({
    /** Unique handle the app looks an integration up by, e.g. `warehouse`, `gmail`. */
    name: v.string(),
    /** What it is, e.g. `postgres`, `gmail`, `anthropic`. */
    type: v.string(),
    auth: authValidator,
    /** Free-form, non-secret settings (schema names, account ids, …). */
    settings: v.any(),
    status: statusValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_name', ['name'])
    .index('by_type', ['type']),
})
