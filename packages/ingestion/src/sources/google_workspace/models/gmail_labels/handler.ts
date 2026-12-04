
// Google Workspace Gmail Labels model handler (domain-wide delegation).
//
// The LABEL REGISTRY — one row per label per mailbox. The label→message
// relationships are already ingested: every message record carries
// `labelIds`, and dbt lifts it into `gmail_messages.label_ids` /
// `all_label_ids`. What was missing is the id→name mapping, so the warehouse
// could only ever say `Label_4107459528961710612` where a human means
// "receipt".
//
// FULL REFRESH, EVERY RUN. `users.labels.list` has no pageToken and no
// incremental form, and a mailbox has tens of labels, not thousands — so the
// handler ignores `syncToken` / `lastSyncTimestamp` entirely and re-lists the
// whole set each time, in one request, for 1 quota unit. There is no cursor to
// lose and nothing to page. `isFullRefreshOnly` is deliberately NOT set on the
// model config: that flag means "skip on incremental syncs", which is the
// opposite of what we want — the registry should refresh on every sync.
//
// The list form returns only `id`, `name`, `type` and (on some labels)
// `messageListVisibility`, `labelListVisibility` and `color`. The per-label
// message/thread COUNTS are not in it — those need `users.labels.get` per
// label, i.e. one request each. Deliberately not done: we can count messages
// per label from `gmail_messages.label_ids`, which is both free and consistent
// with what we actually ingested, where the API's totals cover mail that may
// be outside our lookback window.
//
// Scope: `gmail.readonly`, which already authorizes `users.labels.list` — so
// this model needs NO new domain-wide-delegation scope in the Admin console.
//
// Both producers (this one and the OAuth `GmailLabels` model) write the SAME
// table, so the record shape lives here and the OAuth handler imports it.
// Same arrangement as `gmail_message_contents`: a divergent shape would be a
// silent schema conflict rather than an error.

import { ModelHandler, SyncConfig } from '../../../types'
import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'
import { workspaceGmailMessagesHandler } from '../gmail_messages/handler'

/**
 * Shared by both producers. Not `gmail_label*s*_<something>` — the dbt side
 * reads one table for every mailbox, keyed by `_account`.
 */
export const GMAIL_LABELS_TABLE = 'gmail_labels'

/** The Gmail scope that covers `users.labels.list`. */
export const GMAIL_LABELS_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
]

/**
 * One landed label row.
 *
 * The API object is passed through verbatim rather than copied field by field:
 * the list form is small and stable, and an allowlist here would silently drop
 * anything Google adds. `gmail_account_email` mirrors the bodies record so a
 * row is self-describing even where `_account` is null (pre-stream-discovery
 * rows exist in `gmail_messages` for exactly that reason).
 */
export function toLabelRecord({
  label,
  userEmail,
  syncedAt,
}: {
  label: any
  userEmail: string
  syncedAt: string
}): any {
  return {
    ...label,
    gmail_account_email: userEmail,
    _updated_at: syncedAt,
  }
}

/**
 * Pull the array out of a `users.labels.list` response.
 *
 * Throws when `labels` is absent rather than treating it as "no labels": every
 * live mailbox has system labels, so a missing array means the call did not
 * return what we think it did, and landing zero rows would make that look like
 * a clean empty sync. Same reasoning as GmailMessages refusing to sync when
 * `users/me/profile` yields no address. An empty array is left alone — legal,
 * and harmless on an append-only table.
 */
export function labelsFromResponse(response: any): any[] {
  if (!response || !Array.isArray(response.labels)) {
    throw new Error(
      'Gmail labels: users.labels.list returned no `labels` array — ' +
        'refusing to land an empty label registry, which would look like a clean sync',
    )
  }
  return response.labels
}

export const workspaceGmailLabelsHandler: ModelHandler = {
  tableName: GMAIL_LABELS_TABLE,

  /**
   * The same mailboxes WorkspaceGmailMessages syncs — delegated rather than
   * re-derived so `_account` / `_stream_id` cannot disagree between the
   * registry and the messages that reference it.
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }) {
    return workspaceGmailMessagesHandler.discoverStreams!({ syncConfig })
  },

  async fetchRecords({
    syncConfig,
    stream,
  }: {
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: any }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    /** Unused: labels.list is a single unpaginated request. */
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
  }> {
    const userEmail = stream.metadata?.userEmail || stream.identifier
    if (!userEmail) {
      throw new Error('Missing userEmail for WorkspaceGmailLabels stream')
    }

    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail,
      scopes: GMAIL_LABELS_SCOPES,
    })

    // `me` resolves to the impersonated user — the delegated token IS them,
    // the same way the messages handler reads users/me/profile per mailbox.
    const response = await makeDirectApiRequestWithRetries({
      connectionId:
        syncConfig.source.nangoConnection?.nangoProviderConnectionId ?? '',
      providerConfigKey:
        syncConfig.source.nangoConnection?.providerConfigKey ?? '',
      endpoint: '/gmail/v1/users/me/labels',
      params: {},
      accessToken,
      baseUrl: 'https://www.googleapis.com',
      maxRetries: 3,
    })

    const syncedAt = new Date().toISOString()
    const records = labelsFromResponse(response).map((label) =>
      toLabelRecord({ label, userEmail, syncedAt }),
    )

    console.log(
      `🏷️  Workspace Gmail labels: ${records.length} labels for ${userEmail}`,
    )

    return {
      records,
      nextPageToken: null,
      nextSyncToken: null,
      hasMore: false,
    }
  },

  /**
   * Required by ModelHandler, kept for testing. There is nothing to vary:
   * labels.list takes no pagination, no cursor and no lookback.
   */
  buildApiRequest() {
    return {
      endpoint: '/gmail/v1/users/me/labels',
      params: {} as Record<string, any>,
    }
  },
}
