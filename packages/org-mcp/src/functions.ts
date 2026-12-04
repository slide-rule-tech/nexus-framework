// The Convex functions behind an org MCP's seven tools. The app calls
// `makeOrgMcpFunctions(surface, hooks)` once and exports the result from one
// module, so each function has its own reference for the gateway:
//
//   // convex/orgMcp.ts
//   const fns = makeOrgMcpFunctions(SURFACE, hooks)
//   export const guide = fns.guide
//   export const read = fns.read   // …edit, draft, write, feedback, queryWarehouse
//
// The surface fixes the org, so no tool takes an organization argument. The
// caller arrives through the gateway's `identityArg`, never from the model.
//
// Errors are always ConvexError with the real message: the gateway passes a
// ConvexError's message to the client and masks anything else as a bare "Tool
// execution failed", so a capability's own failure is caught and re-thrown here
// and the model always sees why a call failed.

import { internalActionGeneric, type GenericActionCtx, type GenericDataModel } from 'convex/server'
import { ConvexError, v } from 'convex/values'
import { mcpCallerValidator } from 'convex-mcp-gateway'

import { checkArgs } from './argCheck'
import {
  CAPABILITY_CLASSES,
  CLASS_MEANING,
  assertCapabilities,
  catalogVersion,
  summarize,
  type CapabilityClass,
  type OrgMcpCaller,
  type OrgMcpCapability,
} from './capabilities'

export type ActionCtx = GenericActionCtx<GenericDataModel>

export type OrgMcpSurface = {
  /** Stable key, also the `surface` recorded with each signal. */
  key: string
  /** Connector name as people see it. */
  displayName: string
  /** HTTP path the MCP is served at, e.g. '/mcp'. */
  path: string
  /** One paragraph on what this connector is for, shown by `guide`. */
  about: string
  /** Notes on the org's data: which tables matter, what they hold. */
  dataNotes: string[]
  /** SQL dialect query_warehouse speaks, named in its description. */
  sqlDialect: string
  /** Who the feedback tool reaches, e.g. 'the people who run this app'. */
  feedbackRecipient: string
  capabilities: OrgMcpCapability<ActionCtx>[]
}

export const FEEDBACK_KINDS = [
  'missing_capability',
  'error',
  'confusing',
  'frustration',
  'other',
] as const

export type OrgMcpSignal = {
  origin: 'feedback' | 'unknown_capability' | 'guide_miss'
  summary: string
  kind?: string
  userWords?: string
  capability?: string
  cls?: string
}

/** What the app supplies: who the caller is, where signals go, how SQL runs. */
export type OrgMcpHooks = {
  /** The caller as a member of the org. Throw (a ConvexError) if they are not. */
  resolveCaller: (ctx: ActionCtx, subject: string) => Promise<OrgMcpCaller>
  /** Record feedback / a missed lookup. */
  recordSignal: (ctx: ActionCtx, caller: OrgMcpCaller, signal: OrgMcpSignal) => Promise<void>
  /** Run one read-only statement and return the result. */
  queryWarehouse: (ctx: ActionCtx, caller: OrgMcpCaller, sql: string) => Promise<unknown>
}

export function errorMessage(err: unknown): string {
  if (err instanceof ConvexError) {
    const d = err.data as unknown
    return typeof d === 'string' ? d : JSON.stringify(d)
  }
  if (err instanceof Error) {
    // Convex prefixes nested failures; keep the part a model can act on.
    return err.message.replace(/^\[Request ID: [^\]]+\]\s*/, '').trim()
  }
  return String(err)
}

export function makeOrgMcpFunctions(surface: OrgMcpSurface, hooks: OrgMcpHooks) {
  assertCapabilities(surface.key, surface.capabilities)
  const version = catalogVersion(surface.capabilities)
  const byClass = (cls: CapabilityClass) => surface.capabilities.filter((c) => c.cls === cls)
  const caller = (ctx: ActionCtx, c: { subject: string }) => hooks.resolveCaller(ctx, c.subject)

  const guide = internalActionGeneric({
    args: { name: v.optional(v.string()), caller: mcpCallerValidator },
    handler: async (ctx, { name, caller: c }): Promise<unknown> => {
      const who = await caller(ctx, c)
      const wanted = name?.trim()
      if (!wanted) {
        return {
          connector: surface.displayName,
          catalogVersion: version,
          about: surface.about,
          howToUse:
            'Each capability is run through the tool for its class: read, edit, draft or write, as `<class>({ name, args })`. Call guide({ name }) for a capability’s full description and argument schema before its first use. A name can exist in two classes (a draft prepares, a write commits).',
          classes: CLASS_MEANING,
          capabilities: Object.fromEntries(
            CAPABILITY_CLASSES.map((cls) => [
              cls,
              byClass(cls).map((cap) => ({ name: cap.name, summary: summarize(cap.description) })),
            ]),
          ),
          data: surface.dataNotes,
          feedback: `If something the user needs is missing, a call keeps failing, or the user is frustrated with this connector, call feedback with a one-sentence summary — it goes to ${surface.feedbackRecipient}.`,
        }
      }
      const matches = surface.capabilities.filter((cap) => cap.name === wanted)
      if (matches.length === 0) {
        await hooks.recordSignal(ctx, who, {
          origin: 'guide_miss',
          summary: `guide lookup for "${wanted}" found nothing`,
          capability: wanted,
        })
        return {
          found: false,
          name: wanted,
          message: `No capability named "${wanted}". These exist:`,
          capabilities: Object.fromEntries(
            CAPABILITY_CLASSES.map((cls) => [cls, byClass(cls).map((cap) => cap.name)]),
          ),
        }
      }
      return {
        found: true,
        name: wanted,
        catalogVersion: version,
        forms: matches.map((cap) => ({
          class: cap.cls,
          classMeaning: CLASS_MEANING[cap.cls],
          call: `${cap.cls}({ name: "${cap.name}", args: { … } })`,
          description: cap.description,
          args: cap.inputSchema,
          ...(cap.requiredRoles?.length ? { requiresRole: cap.requiredRoles } : {}),
        })),
      }
    },
  })

  const dispatcher = (cls: CapabilityClass) =>
    internalActionGeneric({
      args: { name: v.string(), args: v.optional(v.any()), caller: mcpCallerValidator },
      handler: async (ctx, { name, args, caller: c }): Promise<unknown> => {
        const who = await caller(ctx, c)
        const wanted = name.trim()
        const cap = surface.capabilities.find((x) => x.cls === cls && x.name === wanted)
        if (!cap) {
          const elsewhere = surface.capabilities.filter((x) => x.name === wanted)
          if (elsewhere.length) {
            const other = elsewhere.map((x) => x.cls)
            throw new ConvexError(
              `"${wanted}" is not a ${cls} capability; it exists as ${other.join(' and ')}. Call ${other
                .map((o) => `${o}({ name: "${wanted}", args })`)
                .join(' or ')}.`,
            )
          }
          await hooks.recordSignal(ctx, who, {
            origin: 'unknown_capability',
            summary: `${cls}("${wanted}") — no such capability`,
            capability: wanted,
            cls,
          })
          const names = byClass(cls).map((x) => x.name)
          throw new ConvexError(
            `No ${cls} capability named "${wanted}". ${cls} capabilities: ${
              names.join(', ') || '(none)'
            }. Call guide() for the full list.`,
          )
        }

        if (cap.requiredRoles?.length && !cap.requiredRoles.includes(who.role)) {
          throw new ConvexError(
            `${cls}("${cap.name}") requires role ${cap.requiredRoles.join(' or ')}; you are ${who.role}.`,
          )
        }

        const checked = checkArgs(cap.inputSchema, args)
        if (!checked.ok) {
          throw new ConvexError(
            `Invalid args for ${cls}("${cap.name}"): ${checked.errors.join('; ')}. Expected: ${JSON.stringify(cap.inputSchema)}`,
          )
        }
        try {
          return await cap.run(ctx, who, checked.value as Record<string, unknown>)
        } catch (err) {
          throw new ConvexError(`${cls}("${cap.name}") failed: ${errorMessage(err)}`)
        }
      },
    })

  const feedback = internalActionGeneric({
    args: {
      summary: v.string(),
      kind: v.optional(v.string()),
      userWords: v.optional(v.string()),
      capability: v.optional(v.string()),
      caller: mcpCallerValidator,
    },
    handler: async (ctx, { summary, kind, userWords, capability, caller: c }): Promise<unknown> => {
      const who = await caller(ctx, c)
      if (!summary.trim()) throw new ConvexError('summary is required')
      const k = kind?.trim().toLowerCase()
      const normalizedKind = k && (FEEDBACK_KINDS as ReadonlyArray<string>).includes(k) ? k : 'other'
      await hooks.recordSignal(ctx, who, {
        origin: 'feedback',
        summary,
        kind: normalizedKind,
        userWords,
        capability,
      })
      return { recorded: true, message: `Sent to ${surface.feedbackRecipient}. Thank you.` }
    },
  })

  const queryWarehouse = internalActionGeneric({
    args: { sql: v.string(), caller: mcpCallerValidator },
    handler: async (ctx, { sql, caller: c }): Promise<unknown> => {
      const who = await caller(ctx, c)
      try {
        return await hooks.queryWarehouse(ctx, who, sql)
      } catch (err) {
        throw new ConvexError(`query_warehouse failed: ${errorMessage(err)}`)
      }
    },
  })

  return {
    guide,
    read: dispatcher('read'),
    edit: dispatcher('edit'),
    draft: dispatcher('draft'),
    write: dispatcher('write'),
    feedback,
    queryWarehouse,
  }
}
