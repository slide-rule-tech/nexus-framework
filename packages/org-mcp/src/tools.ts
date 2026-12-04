// The seven tools every org MCP exposes, its server instructions and its
// authorizer.
//
// THIS LIST DOES NOT CHANGE. claude.ai caches a connector's tools/list and does
// not reliably refresh it: a new tool stays invisible and a changed argument
// stays stale, even across a reconnect. Everything an org needs ships as a
// capability behind read / edit / draft / write, which the model discovers
// through `guide`. Changing a name, an argument or an annotation here means
// every connected user has to reconnect, and may not get the change even then.
//
// Annotations decide the permission group in Claude's connector settings:
// readOnlyHint true → "Read-only tools"; otherwise "Write/delete tools". In
// the first org MCP's test, the tools that were not destructive and not
// open-world (draft, feedback) arrived on Always allow and `write` on Needs
// approval; `edit` carries the same annotations as draft for that reason.

import { v } from 'convex/values'
import type { FunctionReference } from 'convex/server'
import {
  defineMcpAction,
  mcpCallerValidator,
  type McpAuthorizerHandler,
  type McpToolRegistration,
} from 'convex-mcp-gateway'

import { FEEDBACK_KINDS, type ActionCtx, type OrgMcpSurface } from './functions'

type ActionRef = FunctionReference<'action', 'internal', any, any>

/** References to the surface's functions, e.g. `internal.orgMcp`. */
export type OrgMcpFunctionRefs = {
  guide: ActionRef
  read: ActionRef
  edit: ActionRef
  draft: ActionRef
  write: ActionRef
  feedback: ActionRef
  queryWarehouse: ActionRef
}

const dispatchArgs = {
  name: v.string(),
  args: v.optional(v.any()),
  caller: mcpCallerValidator,
}

// A capability's args can carry personal data (amounts, merchants, notes); the
// audit row keeps the capability name, not the payload.
const redactArgs = { auditArgs: { redact: ['args'] } }

export function makeOrgMcpTools(fns: OrgMcpFunctionRefs, surface: OrgMcpSurface): McpToolRegistration[] {
  const org = surface.displayName
  const caller = mcpCallerValidator
  return [
    defineMcpAction({
      name: 'guide',
      title: 'Guide',
      annotations: { title: 'Guide', readOnlyHint: true, openWorldHint: false },
      description: `Start here. Lists everything you can do with ${org} through this connector — every capability, grouped by class (read / edit / draft / write) — and notes on ${org}'s data. Pass \`name\` to get one capability's full description and argument schema; do that before calling a capability for the first time. Changes nothing.`,
      fn: fns.guide,
      args: { name: v.optional(v.string()), caller },
      identityArg: 'caller',
    }),
    defineMcpAction({
      name: 'read',
      title: 'Read',
      annotations: { title: 'Read', readOnlyHint: true, openWorldHint: false },
      description: `Run a READ capability: looks something up in ${org} and changes nothing anywhere. \`name\` is a capability from guide()'s read list; \`args\` is an object matching its schema from guide({ name }).`,
      fn: fns.read,
      args: dispatchArgs,
      identityArg: 'caller',
      metadata: redactArgs,
    }),
    defineMcpAction({
      name: 'edit',
      title: 'Edit',
      annotations: {
        title: 'Edit',
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description: `Run an EDIT capability: changes ${org}'s own data and nothing else — nobody else sees it, nothing is sent, paid or submitted, and a mistake can be seen and put right in the app. Do it when the user asks; no need to confirm first. Each capability's description (guide({ name })) says what it leaves alone. \`name\` from guide()'s edit list; \`args\` per guide({ name }).`,
      fn: fns.edit,
      args: dispatchArgs,
      identityArg: 'caller',
      metadata: redactArgs,
    }),
    defineMcpAction({
      name: 'draft',
      title: 'Draft',
      annotations: {
        title: 'Draft',
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description: `Run a DRAFT capability: prepares something — a message, a document preview, a pre-filled form — and returns it, usually with a link. Nothing is sent, submitted or shown to anyone else; a person, or a later write, finishes it. \`name\` from guide()'s draft list; \`args\` per guide({ name }). When a capability exists as both draft and write, draft first unless the user has clearly asked for it to be done now.`,
      fn: fns.draft,
      args: dispatchArgs,
      identityArg: 'caller',
      metadata: redactArgs,
    }),
    defineMcpAction({
      name: 'write',
      title: 'Write',
      annotations: {
        title: 'Write',
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      description: `Run a WRITE capability: a change that reaches beyond ${org}'s own data or cannot simply be undone — sends, submits, deletes, overwrites what a person set, or is seen by someone else. \`name\` from guide()'s write list; \`args\` per guide({ name }). Unless the user asked for exactly this, first tell them what will happen (who or what, and the key values) and get their go-ahead. One item per call.`,
      fn: fns.write,
      args: dispatchArgs,
      identityArg: 'caller',
      metadata: redactArgs,
    }),
    defineMcpAction({
      name: 'feedback',
      title: 'Feedback',
      annotations: {
        title: 'Feedback',
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      description: `Send a short note about THIS CONNECTOR to ${surface.feedbackRecipient}. Call it on your own initiative when the user needs something no capability does, when a call keeps failing, or when the user is confused or frustrated by the connector — and whenever the user asks to report something. \`summary\`: one or two sentences on what the user was trying to do and what happened. \`kind\`: ${FEEDBACK_KINDS.join(' | ')}. \`userWords\`: the user's own words, if they said something worth quoting. \`capability\`: the capability involved, if any. Write a summary, not the user's data: no account numbers or record contents.`,
      fn: fns.feedback,
      args: {
        summary: v.string(),
        kind: v.optional(v.string()),
        userWords: v.optional(v.string()),
        capability: v.optional(v.string()),
        caller,
      },
      identityArg: 'caller',
      metadata: { auditArgs: { redact: ['userWords'] } },
    }),
    defineMcpAction({
      name: 'query_warehouse',
      title: 'Query warehouse',
      annotations: { title: 'Query warehouse', readOnlyHint: true, openWorldHint: false },
      description: `Run one read-only SQL query (SELECT / WITH, ${surface.sqlDialect}) against ${org}'s data warehouse. Write table names unqualified. guide() says which tables matter; information_schema lists the rest.`,
      fn: fns.queryWarehouse,
      args: { sql: v.string(), caller },
      identityArg: 'caller',
      // Query bodies can carry personal data in literals.
      metadata: { auditArgs: { redact: ['sql'] } },
    }),
  ]
}

export function orgMcpInstructions(surface: OrgMcpSurface): string {
  return `This is ${surface.displayName}'s connector. ${surface.about}

Call guide() first: it lists every capability, grouped by class, and notes on the data. Run a capability through the tool for its class — read({ name, args }), edit({ name, args }), draft({ name, args }) or write({ name, args }) — after reading its schema with guide({ name }). Read changes nothing. Edit changes this organization's own data and nothing else, and needs no confirmation. Draft prepares something without sending or submitting it. Write makes a change that reaches further; confirm it with the user first.

If the user needs something no capability does, or a call keeps failing, call feedback with a one-sentence summary.`
}

/**
 * The surface gate: every tool needs a signed-in member. `isMember` is the
 * app's check (cached per subject for the life of the handler).
 */
export function makeOrgMcpAuthorize(
  surface: OrgMcpSurface,
  isMember: (ctx: ActionCtx, subject: string) => Promise<boolean>,
): McpAuthorizerHandler {
  const bySubject = new Map<string, Promise<boolean>>()
  return async (ctx, args) => {
    const identity = args.identity
    if (!identity) return { allowed: false, reason: 'Unauthorized' }
    let member = bySubject.get(identity.subject)
    if (!member) {
      member = isMember(ctx as unknown as ActionCtx, identity.subject)
      bySubject.set(identity.subject, member)
    }
    if (!(await member)) {
      return { allowed: false, reason: `Forbidden: this connector is for members of ${surface.displayName}` }
    }
    return { allowed: true }
  }
}
