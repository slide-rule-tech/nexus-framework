
// Gmail Labels model handler (OAuth / Nango path).
//
// The mirror of WorkspaceGmailLabels for a mailbox reached through a user's
// own OAuth grant instead of domain-wide delegation. The ONLY real difference
// is auth: the Nango proxy rather than a service-account token minted per
// user. The record shape, the table name and the response handling are
// imported from the Workspace model so the two producers cannot drift — they
// write the SAME table (`gmail_labels`).
//
// FULL REFRESH, EVERY RUN, ONE REQUEST. See the Workspace handler for the
// reasoning; in short, `users.labels.list` has no pageToken and no incremental
// form, a mailbox has tens of labels, and the call costs 1 quota unit — so
// there is no cursor to keep and nothing to page.
//
// Scope: the OAuth integration already requests `gmail.labels.readonly`, and
// `gmail.readonly` covers `users.labels.list` on its own, so this model adds
// no new scope and needs no re-consent.
//
// NOTE for the dbt side: the landing table is append-only, so a label the user
// DELETES in Gmail keeps its last row forever. Deduping "latest row per label
// id" would therefore resurrect it. Take the newest batch per mailbox instead
// — every row from one run shares an `_ingested_at` — so the registry is
// whatever the last successful sync saw.

import { ModelHandler, SyncConfig } from '../../../types'

import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'
import { getNangoSecretKey } from '../../../../nango/secretKey'
import {
  GMAIL_LABELS_TABLE,
  labelsFromResponse,
  toLabelRecord,
} from '../../../google_workspace/models/gmail_labels/handler'
import { GMAIL_RETRY_ON, gmailMessagesHandler } from '../messages/handler'

export const gmailLabelsHandler: ModelHandler = {
  tableName: GMAIL_LABELS_TABLE,

  /**
   * The same single discovered mailbox GmailMessages syncs — reused directly
   * so the registry and the messages that reference its ids carry identical
   * `_account` / `_stream_id`.
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }) {
    return gmailMessagesHandler.discoverStreams!({ syncConfig })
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
    const secretKey = getNangoSecretKey(
      syncConfig.source.nangoConnection?.nangoEnvironment,
    )
    const connectionId =
      syncConfig.source.nangoConnection?.nangoProviderConnectionId
    const providerConfigKey =
      syncConfig.source.nangoConnection?.providerConfigKey

    if (!connectionId || !providerConfigKey || !secretKey) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

    const userEmail = stream.metadata?.userEmail || stream.identifier
    if (!userEmail) {
      throw new Error('Missing userEmail for GmailLabels stream')
    }

    const response = await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: '/gmail/v1/users/me/labels',
      params: {},
      secretKey,
      retries: 3,
      // Gmail reports an exhausted quota as 403, not 429, and Nango's default
      // retry set is >=500/429/network only. One unit is cheap, but this call
      // runs alongside a message sync that may have drained the per-minute
      // bucket. See GMAIL_RETRY_ON.
      retryOn: GMAIL_RETRY_ON,
    })

    const syncedAt = new Date().toISOString()
    const records = labelsFromResponse(response).map((label) =>
      toLabelRecord({ label, userEmail, syncedAt }),
    )

    console.log(`🏷️  Gmail labels: ${records.length} labels for ${userEmail}`)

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
