// The `gmailBodies` option on a Google Workspace source.
//
// Set it and `WorkspaceGmailMessageBodies` becomes an ordinary nightly model:
// it lists each named mailbox straight from the Gmail API from a fixed date
// forward and lands every message's body. Without it the model keeps its
// original dependency-table behaviour (see the handler). Pure helpers, no
// Convex or network, so they unit-test without mocks.
//
//   source.config.gmailBodies = {
//     accounts: ['receipts@example.com'],  // mailboxes to hydrate
//     since: '2026-09-01',                 // floor; the whole mailbox is never pulled
//     query: '-in:sent',                   // optional extra Gmail search terms
//   }

export interface GmailBodiesOption {
  /** Lower-cased mailbox addresses, deduplicated. */
  accounts: string[]
  /** Epoch ms: messages received before this are never fetched. */
  sinceMs: number
  /** Extra Gmail search terms appended to the `after:` floor, or null. */
  query: string | null
}

/**
 * Each run re-lists from the last completed sync minus this overlap, so a
 * message that arrived while the previous run was listing is not missed.
 * Re-fetched bodies land again; dbt keeps the latest per message.
 */
export const GMAIL_BODIES_SYNC_OVERLAP_MS = 24 * 60 * 60 * 1000

export function parseGmailBodiesOption({
  sourceConfig,
}: {
  sourceConfig: unknown
}): GmailBodiesOption | null {
  const raw = (sourceConfig as any)?.gmailBodies
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      'source.config.gmailBodies must be an object: {accounts, since, query?}',
    )
  }
  const accounts: string[] = Array.isArray(raw.accounts)
    ? raw.accounts
        .map((a: unknown) =>
          String(a ?? '')
            .trim()
            .toLowerCase(),
        )
        .filter((a: string) => a.length > 0)
    : []
  if (accounts.length === 0) {
    throw new Error(
      'source.config.gmailBodies.accounts must name at least one mailbox',
    )
  }
  const sinceMs = typeof raw.since === 'string' ? Date.parse(raw.since) : NaN
  if (!Number.isFinite(sinceMs)) {
    throw new Error(
      'source.config.gmailBodies.since must be an ISO date (e.g. "2026-09-01") — bodies are only ever pulled from a date forward, never for the whole mailbox',
    )
  }
  const query =
    typeof raw.query === 'string' && raw.query.trim().length > 0
      ? raw.query.trim()
      : null
  return { accounts: [...new Set(accounts)], sinceMs, query }
}

/**
 * The `q` for messages.list: an `after:` floor (epoch seconds, as Gmail
 * expects) plus the configured search terms. The floor is the later of the
 * configured `since` and the last completed sync backed off by the overlap —
 * so the first run (and a forced full refresh) starts at `since`, and every
 * run after that only re-lists the recent window.
 */
export function buildGmailBodiesListQuery({
  option,
  lastSyncTimestamp,
}: {
  option: GmailBodiesOption
  lastSyncTimestamp?: number | null
}): string {
  const floor = lastSyncTimestamp
    ? Math.max(option.sinceMs, lastSyncTimestamp - GMAIL_BODIES_SYNC_OVERLAP_MS)
    : option.sinceMs
  const parts = [`after:${Math.floor(floor / 1000)}`]
  if (option.query) parts.push(option.query)
  return parts.join(' ')
}
