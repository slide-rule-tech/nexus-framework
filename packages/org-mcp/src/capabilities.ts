// Capabilities: everything an org MCP can do, behind a fixed set of tools.
//
// An org MCP exposes the same seven tools forever — guide, read, edit, draft,
// write, feedback, query_warehouse — because claude.ai caches a connector's
// tool list and does not reliably pick up a new or changed tool, even after a
// reconnect. Everything that changes is a CAPABILITY: a named action reached
// through one of the four class tools and discovered by calling `guide`.
// Adding one is a deploy; nobody reconnects.
//
// The class tools are cut by PERMISSION CLASS, so a person can set each to
// Always allow / Needs approval / Blocked in Claude on its own. The test for a
// capability's class: if Claude did it fifty times by mistake, what is the
// damage?
//
//   read   None. Changes nothing anywhere.
//   edit   Nothing a person cannot see and put right. Changes the org's OWN
//          data and nothing else. A capability is an edit only if both hold:
//            1. only the org's own data changes: nobody else sees it, nothing
//               leaves the system (no email, message, payment, submission);
//            2. a mistake is visible and easy to put right where the data
//               lives (the app's own pages), with no lasting loss.
//          Better still, and the norm for bulk ones: it skips a value a person
//          set and says so, and marks its changes as the model's. A
//          capability's own description says which of those it does; the
//          class does not promise them. Anything that fails 1 or 2 is a write.
//   draft  Clutter someone deletes. Prepares something and hands back a link;
//          nothing takes effect until a person, or a later write, finishes it.
//   write  Real. Sends, submits, deletes, overwrites a person's value, or is
//          seen by someone else.
//
// A capability with a draft and no write is one only a person can finish.

import type { JsonSchema } from './argCheck'

export const CAPABILITY_CLASSES = ['read', 'edit', 'draft', 'write'] as const
export type CapabilityClass = (typeof CAPABILITY_CLASSES)[number]

/** What each class means, as `guide` tells the model. */
export const CLASS_MEANING: Record<CapabilityClass, string> = {
  read: 'Changes nothing anywhere.',
  edit: "Changes this organization's own data and nothing else: nobody else sees it, nothing is sent, paid or submitted, and a mistake can be seen and put right in the app. Each capability's description says what it leaves alone (for most, anything a person set).",
  draft:
    'Prepares something and hands back a link. Nothing takes effect and nobody else sees it until a person, or a later write, finishes it.',
  write:
    "Takes effect outside this organization's own data, or overwrites, deletes or sends: sends, submits, or is seen by someone else.",
}

/** The caller, as the app resolved them from the MCP session. */
export type OrgMcpCaller = {
  /** The auth user id (the MCP session's subject). */
  subject: string
  /** The caller's role in the org. */
  role: string
  email?: string | null
  name?: string | null
}

export type OrgMcpCapability<Ctx = unknown> = {
  /** snake_case; unique per class. A draft and a write may share a name. */
  name: string
  cls: CapabilityClass
  /** LLM-facing: what it does and when to use it. Shown in full by `guide`. */
  description: string
  /** JSON Schema of `args`, as `guide` shows it and the dispatcher checks it. */
  inputSchema: JsonSchema
  /** Roles allowed to call it. Default: any member. */
  requiredRoles?: string[]
  /** Runs the capability with checked args. Throw to fail; the dispatcher
   *  passes the message through to the model. */
  run: (ctx: Ctx, caller: OrgMcpCaller, args: Record<string, unknown>) => Promise<unknown>
}

/** First sentence, for the guide index. */
export function summarize(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim()
  // Don't end the sentence on an abbreviation ("e.g. r-1234…").
  const masked = flat.replace(/\b(e\.g|i\.e|etc|vs)\./gi, (s) =>
    s.replace(/\./g, '\u0000'),
  )
  const m = masked.match(/^(.{12,240}?[.!?])(\s|$)/)
  return (m ? m[1] : masked.slice(0, 240)).replace(/\u0000/g, '.')
}

/**
 * Validate a capability list at module load (deploy time): names are
 * snake_case, unique per class, each has a schema and a run function.
 */
export function assertCapabilities(
  surface: string,
  caps: ReadonlyArray<OrgMcpCapability<any>>,
): void {
  const seen = new Set<string>()
  for (const c of caps) {
    if (!/^[a-z][a-z0-9_]*$/.test(c.name)) {
      throw new Error(`org MCP ${surface}: capability name "${c.name}" must be snake_case`)
    }
    if (!(CAPABILITY_CLASSES as ReadonlyArray<string>).includes(c.cls)) {
      throw new Error(`org MCP ${surface}: capability "${c.name}" has unknown class "${c.cls}"`)
    }
    const key = `${c.cls}:${c.name}`
    if (seen.has(key)) {
      throw new Error(`org MCP ${surface}: duplicate ${c.cls} capability "${c.name}"`)
    }
    seen.add(key)
    if (typeof c.run !== 'function') {
      throw new Error(`org MCP ${surface}: capability "${c.name}" has no run function`)
    }
    if (c.inputSchema?.type !== 'object') {
      throw new Error(`org MCP ${surface}: capability "${c.name}" needs an object inputSchema`)
    }
  }
}

/** A short, stable fingerprint of the catalog, so a user (or Claude) can tell
 *  whether the capability list changed since it last looked. */
export function catalogVersion(caps: ReadonlyArray<OrgMcpCapability<any>>): string {
  const text = caps
    .map((c) => `${c.cls}:${c.name}:${JSON.stringify(c.inputSchema)}`)
    .sort()
    .join('|')
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
