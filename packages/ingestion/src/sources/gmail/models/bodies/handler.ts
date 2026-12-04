
// Gmail Message Bodies model handler (OAuth / Nango path).
//
// The mirror of WorkspaceGmailMessageBodies for a mailbox we reach through a
// user's own OAuth grant instead of domain-wide delegation. The ONLY real
// difference is auth: the Nango proxy rather than a service-account token
// minted per user. Everything else — the option parsing, the list query, the
// MIME walk, the landed record shape, the table name — is imported from the
// Workspace model so the two producers cannot drift. They write the SAME
// table (`gmail_message_contents`), so a divergent record shape would be a
// silent schema conflict rather than an error.
//
// Bodies are deliberately NOT whole-mailbox even when messages are. A body
// pull is `format=full` on every match, up to 750 KiB each, so it is bounded
// by `source.config.gmailBodies`:
//
//   source.config.gmailBodies = {
//     since: '2026-10-01',                       // required floor
//     query: 'from:(squareup.com OR toasttab.com)' // optional extra terms
//   }
//
// `accounts` is accepted (the shared parser requires it) but ignored for
// stream discovery: an OAuth connection authorizes exactly ONE mailbox, and
// GmailMessages' discoverStreams already asks the API which one. Taking the
// mailbox from config instead would let a typo silently sync nothing.

import { ModelHandler, SyncConfig } from '../../../types'

import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'
import { getNangoSecretKey } from '../../../../nango/secretKey'
import { processInBatches } from '../../../../utils/batchRequests'
import {
  buildGmailBodiesListQuery,
  parseGmailBodiesOption,
} from '../../../google_workspace/models/gmail_message_bodies/option'
import {
  findHeader,
  isSkippableMessageFetchError,
  toBodyRecord,
} from '../../../google_workspace/models/gmail_message_bodies/handler'
import { GMAIL_RETRY_ON, gmailMessagesHandler } from '../messages/handler'

export interface GmailBodyFailedRequest {
  type: 'nango_proxy'
  messageId: string
  userEmail: string
  endpoint: string
  params: Record<string, any>
  error: string
}

export const gmailMessageBodiesHandler: ModelHandler = {
  // NOT `gmail_message_bodies`: the `gmail_message_body` BBP enricher already
  // lands that name in the same dataset with a different column set, and one
  // landing table cannot hold both shapes. Same choice the Workspace model
  // makes, and the reason dbt points `message_bodies.identifier` here.
  tableName: 'gmail_message_contents',

  /**
   * The same single discovered mailbox GmailMessages syncs — reused directly
   * so the two models can never disagree about whose mailbox this is, and so
   * `_account` / `_stream_id` match across both tables.
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }) {
    return gmailMessagesHandler.discoverStreams!({ syncConfig })
  },

  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    lastSyncTimestamp,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: any }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: GmailBodyFailedRequest[]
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
      throw new Error('Missing userEmail for GmailMessageBodies stream')
    }

    // No dependency-table fallback here, unlike the Workspace model: without
    // the option there is no bounded window, and an unbounded body pull over
    // a personal mailbox's whole history is exactly what must not happen by
    // accident. Fail loudly instead.
    const option = parseGmailBodiesOption({
      sourceConfig: syncConfig.source.config,
    })
    if (!option) {
      throw new Error(
        'GmailMessageBodies requires source.config.gmailBodies ({ since, query? }) — ' +
          'bodies are never pulled for a whole mailbox',
      )
    }

    const q = buildGmailBodiesListQuery({ option, lastSyncTimestamp })
    console.log(
      `📧 Gmail bodies: listing ${userEmail} with q="${q}" (pageToken=${pageToken || 'none'})`,
    )

    const listResponse = await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: '/gmail/v1/users/me/messages',
      params: {
        q,
        maxResults: limit,
        ...(pageToken ? { pageToken } : {}),
      },
      secretKey,
      retries: 5,
      retryOn: GMAIL_RETRY_ON,
    })

    const messageIds: Array<{ id: string }> = listResponse.messages || []
    const failedRequests: GmailBodyFailedRequest[] = []
    const fetchedAt = new Date().toISOString()
    const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))

    const fetched = await processInBatches({
      items: messageIds,
      processor: async (msg: { id: string }) => {
        const endpoint = `/gmail/v1/users/me/messages/${msg.id}`
        const params = { format: 'full' }
        try {
          const messageResponse = await makeNangoProxyRequest({
            connectionId,
            providerConfigKey,
            endpoint,
            params,
            secretKey,
            retries: 5,
            retryOn: GMAIL_RETRY_ON,
          })
          return toBodyRecord({
            messageResponse,
            userEmail,
            messageIdHeader: findHeader({
              headers: messageResponse.payload?.headers,
              name: 'Message-ID',
            }),
            gmailMessageId: msg.id,
            fetchedAt,
          })
        } catch (error: any) {
          // A message deleted or made inaccessible between the list and the
          // fetch is normal churn, not a sync failure — record and move on.
          if (isSkippableMessageFetchError({ message: error.message })) {
            console.warn(`⚠️ Gmail bodies: skipping message ${msg.id}`, {
              userEmail,
              error: error.message?.substring(0, 300),
            })
            failedRequests.push({
              type: 'nango_proxy',
              messageId: msg.id,
              userEmail,
              endpoint,
              params,
              error: error.message?.substring(0, 500) || 'Unknown error',
            })
            return null
          }
          throw error
        }
      },
      concurrency,
      batchDelayMs: 0,
    })

    const records = fetched.filter((r: any) => r !== null)
    const hasMore = !!listResponse.nextPageToken

    console.log(
      `📧 Gmail bodies: ${records.length}/${messageIds.length} bodies for ${userEmail}, hasMore=${hasMore}`,
    )

    return {
      records,
      nextPageToken: listResponse.nextPageToken || null,
      // Bodies re-list from a timestamp floor every run; there is no cursor
      // to carry, and the overlap in buildGmailBodiesListQuery is what makes
      // that safe.
      nextSyncToken: null,
      hasMore,
      failedRequests,
    }
  },

  buildApiRequest(pageToken: string | null) {
    return {
      endpoint: '/gmail/v1/users/me/messages',
      params: pageToken ? { pageToken } : {},
    }
  },
}
