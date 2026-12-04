
// Gmail Messages model handler
// Fetches metadata only (no body text) for performance

import { ModelHandler, SyncConfig } from '../../../types'

import { GmailMessage } from './types'
import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'
import { getNangoSecretKey } from '../../../../nango/secretKey'
import { processInBatches } from '../../../../utils/batchRequests'

/**
 * Custom error for expired history ID (requires full refresh)
 */
/**
 * Gmail reports per-minute quota exhaustion as HTTP **403** with
 * `reason: rateLimitExceeded`, not 429. Nango's default retry set
 * (>=500/429/network) therefore treats the one transient failure that
 * actually matters as permanent, and the stream hard-fails instead of backing
 * off. Includes the 5xx/429 defaults because `Retry-On` is a list and we do
 * not rely on it being additive.
 */
export const GMAIL_RETRY_ON = [403, 429, 500, 502, 503, 504]

export class GmailHistoryExpiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GmailHistoryExpiredError'
  }
}

/**
 * Expired-history recovery must stay in timestamp-sync mode across pages:
 * the workflow passes the same (expired) syncToken to every page, and a
 * messages.list pageToken cannot be replayed against history.list. Recovery
 * page tokens are marked with this prefix so every page of a recovery
 * bypasses the incremental path.
 */
export const RECOVERY_PAGE_TOKEN_PREFIX = 'gmail-recovery:'

/**
 * Timestamp recoveries re-fetch from the last completed sync's START time —
 * but messages that arrived while that sync's listing was already past them
 * sit exactly on the boundary. Back the floor off by a day so recovery
 * overlaps the last success instead of abutting it. Overlap only costs
 * duplicate fetches (records upsert by message id); a boundary miss is
 * silent data loss.
 */
export const RECOVERY_OVERLAP_MS = 24 * 60 * 60 * 1000

export function markRecoveryPages<T extends { nextPageToken: string | null }>(
  result: T,
): T {
  return {
    ...result,
    nextPageToken: result.nextPageToken
      ? `${RECOVERY_PAGE_TOKEN_PREFIX}${result.nextPageToken}`
      : null,
  }
}

/**
 * Failed request info for retry system
 * This is the shape of the request blob stored in failedIngestionRequests
 */
export interface GmailFailedRequest {
  type: 'nango_proxy'
  messageId: string
  threadId?: string
  endpoint: string
  params: Record<string, any>
  error: string
  errorCode?: string
}

/**
 * Extract HTTP error code from error message
 */
function extractErrorCode(message?: string): string | undefined {
  if (!message) return undefined
  // Match 3-digit HTTP status codes
  const match = message.match(/\b(4\d{2}|5\d{2})\b/)
  return match ? match[1] : undefined
}

function isSkippableMessageFetchError({
  errorMessage,
}: {
  errorMessage?: string
}): boolean {
  if (!errorMessage) {
    return false
  }
  // A quota 403 is NOT a skippable message. Gmail reports per-minute quota
  // exhaustion as 403 with `reason: rateLimitExceeded`, which is shaped
  // exactly like the "this message is forbidden" 403 this function is meant
  // to swallow. Swallowing it would turn an exhausted quota into a silently
  // short sync — every remaining message on the page dropped and recorded as
  // individually inaccessible — instead of a failure anyone would notice.
  // Let it propagate; Nango's retryOn backs it off first.
  if (
    /rateLimitExceeded|Quota exceeded|RATE_LIMIT_EXCEEDED/i.test(errorMessage)
  ) {
    return false
  }
  return (
    errorMessage.includes('404') ||
    errorMessage.includes('400') ||
    errorMessage.includes('403') ||
    errorMessage.includes('410') ||
    errorMessage.includes('Precondition') ||
    errorMessage.includes('failedPrecondition')
  )
}

function createFailedRequest({
  messageId,
  threadId,
  endpoint,
  params,
  errorMessage,
}: {
  messageId: string
  threadId?: string
  endpoint: string
  params: Record<string, any>
  errorMessage?: string
}): GmailFailedRequest {
  return {
    type: 'nango_proxy',
    messageId,
    threadId,
    endpoint,
    params,
    error: errorMessage?.substring(0, 500) || 'Unknown error',
    errorCode: extractErrorCode(errorMessage),
  }
}

export async function fetchSingleGmailMessage({
  messageId,
  syncConfig,
  secretKey,
  threadId,
  skipOnKnownErrors = true,
}: {
  messageId: string
  syncConfig: SyncConfig
  secretKey: string
  threadId?: string
  skipOnKnownErrors?: boolean
}): Promise<{
  message: GmailMessage | null
  failedRequest?: GmailFailedRequest
}> {
  const endpoint = `/gmail/v1/users/me/messages/${messageId}`
  // `metadata`, NOT `full`. This model keeps only the top-level fields and
  // payload.headers (see transformMessage) and never reads the body — but
  // `format=full` costs 60 Gmail quota units against a 6,000/minute/user
  // ceiling, versus 20 for `metadata`. That is 100 messages a minute instead
  // of 300, and it is what made the first whole-mailbox backfill die on a 403
  // after ~100 messages. Verified against the live API: `metadata` returns
  // historyId, id, internalDate, labelIds, sizeEstimate, snippet, threadId
  // and the complete headers array — byte-identical to what `full` gave us
  // here, minus the body we were discarding. Bodies have their own model.
  const params = { format: 'metadata' }

  try {
    const message = await makeNangoProxyRequest({
      connectionId:
        syncConfig.source.nangoConnection!.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
      endpoint,
      params,
      secretKey,
      retries: 5,
      retryOn: GMAIL_RETRY_ON,
    })
    return { message }
  } catch (error: any) {
    const errorMessage = error.message
    if (
      skipOnKnownErrors &&
      isSkippableMessageFetchError({ errorMessage: error.message })
    ) {
      return {
        message: null,
        failedRequest: createFailedRequest({
          messageId,
          threadId,
          endpoint,
          params,
          errorMessage,
        }),
      }
    }
    throw error
  }
}

/**
 * Build API request configuration
 */
function buildApiRequest({
  pageToken,
  syncToken,
  lookbackLimits,
}: {
  pageToken: string | null
  syncToken: string | null
  lookbackLimits?: {
    sync_lookback_token_limit?: string
    sync_lookback_timestamp_limit?: string
    sync_lookforward_timestamp?: string
  }
}): {
  endpoint: string
  params: Record<string, any>
} {
  const params: Record<string, any> = {
    maxResults: 500,
  }

  if (pageToken) {
    params.pageToken = pageToken
  }

  // Incremental sync: use history.list endpoint
  if (syncToken) {
    params.startHistoryId = syncToken
    params.historyTypes = 'messageAdded'
    return {
      endpoint: '/gmail/v1/users/me/history',
      params,
    }
  }

  // Full sync: use messages.list endpoint
  if (lookbackLimits?.sync_lookback_timestamp_limit) {
    const lookbackDate = new Date(lookbackLimits.sync_lookback_timestamp_limit)
    const unixTimestampSeconds = Math.floor(lookbackDate.getTime() / 1000)
    params.q = `after:${unixTimestampSeconds}`
  }

  return {
    endpoint: '/gmail/v1/users/me/messages',
    params,
  }
}

/**
 * Full sync: fetch all messages using messages.list
 * @param afterTimestamp - Optional timestamp to filter messages (for recovery when no syncToken)
 */
async function fetchRecordsFull({
  syncConfig,
  pageToken,
  limit,
  secretKey,
  afterTimestamp,
}: {
  syncConfig: SyncConfig
  pageToken: string | null
  limit: number
  secretKey: string
  afterTimestamp?: number | null
}): Promise<{
  records: any[]
  nextPageToken: string | null
  nextSyncToken: string | null
  hasMore: boolean
  failedRequests: GmailFailedRequest[]
}> {
  // Build lookback limits, prioritizing afterTimestamp for recovery
  let lookbackLimits = syncConfig.source.config || {}

  if (afterTimestamp) {
    // Override with afterTimestamp for recovery - use ISO string format.
    // Backed off by RECOVERY_OVERLAP_MS so recovery overlaps the last
    // completed sync instead of abutting its start time.
    const floor = afterTimestamp - RECOVERY_OVERLAP_MS
    lookbackLimits = {
      ...lookbackLimits,
      sync_lookback_timestamp_limit: new Date(floor).toISOString(),
    }
    console.log(
      `📧 Gmail: Performing recovery sync with floor: ${new Date(floor).toISOString()} (lastSync ${new Date(afterTimestamp).toISOString()} − 24h)`,
    )
  } else {
    console.log('📧 Gmail: Performing full sync via messages.list')
  }

  // On the first page, capture the mailbox's CURRENT historyId from the
  // profile. Deriving the sync token only from fetched messages' historyIds
  // is fragile — a quiet mailbox's newest message can carry a historyId
  // already near the edge of Gmail's retention window, so the stored token
  // expires almost immediately and wedges the stream on the next
  // incremental. Fetched BEFORE listing so messages arriving mid-sync sort
  // above it and the next incremental still picks them up. Best-effort: on
  // failure we fall back to the message-derived max (pre-existing behavior).
  let profileHistoryId: string | null = null
  if (!pageToken) {
    try {
      const profile = await makeNangoProxyRequest({
        connectionId:
          syncConfig.source.nangoConnection!.nangoProviderConnectionId,
        providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
        endpoint: '/gmail/v1/users/me/profile',
        params: {},
        secretKey,
        retries: 3,
        retryOn: GMAIL_RETRY_ON,
      })
      profileHistoryId = profile?.historyId ?? null
      console.log(`📧 Gmail: profile historyId: ${profileHistoryId}`)
    } catch (error: any) {
      console.warn(
        `⚠️ Gmail: profile historyId fetch failed (falling back to message-derived token)`,
        { error: error.message?.substring(0, 300) },
      )
    }
  }

  const apiRequest = buildApiRequest({
    pageToken,
    syncToken: null,
    lookbackLimits,
  })

  const listResponse = await makeNangoProxyRequest({
    connectionId: syncConfig.source.nangoConnection!.nangoProviderConnectionId,
    providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
    endpoint: apiRequest.endpoint,
    params: {
      ...apiRequest.params,
      maxResults: limit,
    },
    secretKey,
    retries: 5,
    retryOn: GMAIL_RETRY_ON,
  })

  const messageIds = listResponse.messages || []
  console.log(`📧 Gmail: Found ${messageIds.length} messages to fetch`)

  // Capped at 10 to match the Workspace Gmail handler. At limit=250 the old
  // min(15, …) burst 15 concurrent gets, well over Gmail's per-user rate
  // ceiling, which spends the per-minute budget in a few seconds.
  const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))
  const failedRequests: GmailFailedRequest[] = []

  const messageDetails = await processInBatches({
    items: messageIds,
    processor: async (msg: { id: string; threadId: string }, index: number) => {
      try {
        const fetchResult = await fetchSingleGmailMessage({
          messageId: msg.id,
          threadId: msg.threadId,
          syncConfig,
          secretKey,
        })
        if (!fetchResult.message) {
          console.warn(
            `⚠️ Gmail: Skipping message [${index + 1}/${messageIds.length}]`,
            {
              messageId: msg.id,
              threadId: msg.threadId,
              error: fetchResult.failedRequest?.error,
            },
          )
          if (fetchResult.failedRequest) {
            failedRequests.push(fetchResult.failedRequest)
          }
          return null
        }
        return fetchResult.message
      } catch (error: any) {
        console.error(`❌ Gmail: Unexpected error fetching message`, {
          messageId: msg.id,
          error: error.message,
        })
        throw error
      }
    },
    concurrency,
    batchDelayMs: 0,
  })

  // Filter out null values (skipped messages)
  const validMessages = messageDetails.filter(
    (m): m is GmailMessage => m !== null,
  )

  if (failedRequests.length > 0) {
    console.warn(
      `⚠️ Gmail: ${failedRequests.length}/${messageIds.length} messages failed (${validMessages.length} succeeded)`,
    )
  }

  // Find max historyId from fetched messages for incremental sync token
  let maxHistoryId: string | null = null
  for (const message of validMessages) {
    if (
      message.historyId &&
      (!maxHistoryId || BigInt(message.historyId) > BigInt(maxHistoryId))
    ) {
      maxHistoryId = message.historyId
    }
  }
  // Prefer the profile's current historyId when it's ahead of the message-
  // derived max (the workflow takes the max across pages, so returning it
  // on page 1 is sufficient).
  if (
    profileHistoryId &&
    (!maxHistoryId || BigInt(profileHistoryId) > BigInt(maxHistoryId))
  ) {
    maxHistoryId = profileHistoryId
  }
  console.log(
    `📧 Gmail: nextSyncToken=${maxHistoryId} (profile=${profileHistoryId ?? 'n/a'})`,
  )

  const records = validMessages.map((message: GmailMessage) =>
    transformMessage(message),
  )

  const hasMore = !!listResponse.nextPageToken

  console.log(
    `📧 Gmail full sync: ${records.length} records, hasMore=${hasMore}, maxHistoryId=${maxHistoryId}`,
  )

  // IMPORTANT: Always return maxHistoryId, not just on the last page!
  // Gmail returns messages newest-first, so the FIRST page has the highest historyIds.
  // The workflow must track the maximum historyId across all pages.
  return {
    records,
    nextPageToken: listResponse.nextPageToken || null,
    nextSyncToken: maxHistoryId,
    hasMore,
    failedRequests,
  }
}

/**
 * Incremental sync: fetch changed messages using history.list
 */
async function fetchRecordsIncremental({
  syncConfig,
  pageToken,
  syncToken,
  limit,
  secretKey,
}: {
  syncConfig: SyncConfig
  pageToken: string | null
  syncToken: string
  limit: number
  secretKey: string
}): Promise<{
  records: any[]
  nextPageToken: string | null
  nextSyncToken: string | null
  hasMore: boolean
  failedRequests: GmailFailedRequest[]
}> {
  console.log(
    `📧 Gmail: Performing incremental sync via history.list, startHistoryId=${syncToken}`,
  )

  const params: Record<string, any> = {
    startHistoryId: syncToken,
    maxResults: limit,
    historyTypes: 'messageAdded',
  }

  if (pageToken) {
    params.pageToken = pageToken
  }

  let historyResponse: any
  try {
    historyResponse = await makeNangoProxyRequest({
      connectionId:
        syncConfig.source.nangoConnection!.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
      endpoint: '/gmail/v1/users/me/history',
      params,
      secretKey,
      retries: 5,
      retryOn: GMAIL_RETRY_ON,
    })
  } catch (error: any) {
    // Gmail History API returns various errors when historyId is invalid/expired:
    // - 404: historyId not found
    // - 410: historyId gone/expired
    // - 400 with "failedPrecondition": historyId precondition check failed
    if (
      error.message?.includes('404') ||
      error.message?.includes('410') ||
      error.message?.includes('400') ||
      error.message?.includes('historyId is too old') ||
      error.message?.includes('Start history id') ||
      error.message?.includes('failedPrecondition') ||
      error.message?.includes('Precondition check failed')
    ) {
      console.warn(`⚠️ Gmail: History API error - full refresh required`, {
        syncToken,
        endpoint: '/gmail/v1/users/me/history',
        params,
        error: error.message?.substring(0, 500),
      })
      throw new GmailHistoryExpiredError(
        `Gmail history ID ${syncToken} has expired. A full refresh is required.`,
      )
    }
    console.error(`❌ Gmail: Unexpected History API error`, {
      syncToken,
      endpoint: '/gmail/v1/users/me/history',
      params,
      error: error.message,
    })
    throw error
  }

  const addedMessageIds = new Set<string>()
  const historyEntries = historyResponse.history || []

  for (const entry of historyEntries) {
    if (entry.messagesAdded) {
      for (const added of entry.messagesAdded) {
        if (added.message?.id) {
          addedMessageIds.add(added.message.id)
        }
      }
    }
  }

  console.log(
    `📧 Gmail incremental: Found ${addedMessageIds.size} changed messages from ${historyEntries.length} history entries`,
  )

  if (addedMessageIds.size === 0) {
    return {
      records: [],
      nextPageToken: historyResponse.nextPageToken || null,
      nextSyncToken: historyResponse.historyId || syncToken,
      hasMore: !!historyResponse.nextPageToken,
      failedRequests: [],
    }
  }

  // Capped at 10 to match the Workspace Gmail handler. At limit=250 the old
  // min(15, …) burst 15 concurrent gets, well over Gmail's per-user rate
  // ceiling, which spends the per-minute budget in a few seconds.
  const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))
  const messageIdArray = Array.from(addedMessageIds)
  const failedRequests: GmailFailedRequest[] = []

  const messageDetails = await processInBatches({
    items: messageIdArray,
    processor: async (msgId: string, index: number) => {
      try {
        const fetchResult = await fetchSingleGmailMessage({
          messageId: msgId,
          syncConfig,
          secretKey,
        })
        if (!fetchResult.message) {
          console.warn(
            `⚠️ Gmail: Skipping message [${index + 1}/${messageIdArray.length}]`,
            {
              messageId: msgId,
              error: fetchResult.failedRequest?.error,
            },
          )
          if (fetchResult.failedRequest) {
            failedRequests.push(fetchResult.failedRequest)
          }
          return null
        }
        return fetchResult.message
      } catch (error: any) {
        console.error(`❌ Gmail: Unexpected error fetching message`, {
          messageId: msgId,
          error: error.message,
        })
        throw error
      }
    },
    concurrency,
    batchDelayMs: 0,
  })

  const validMessages = messageDetails.filter(
    (m: GmailMessage | null) => m !== null,
  )

  if (failedRequests.length > 0) {
    console.warn(
      `⚠️ Gmail: ${failedRequests.length}/${messageIdArray.length} messages failed (${validMessages.length} succeeded)`,
    )
  }

  const records = validMessages.map((message: GmailMessage) =>
    transformMessage(message),
  )

  const hasMore = !!historyResponse.nextPageToken

  console.log(
    `📧 Gmail incremental sync: ${records.length} records, hasMore=${hasMore}, newHistoryId=${historyResponse.historyId}`,
  )

  // Always return historyId - workflow will track the maximum across pages
  return {
    records,
    nextPageToken: historyResponse.nextPageToken || null,
    nextSyncToken: historyResponse.historyId || syncToken,
    hasMore,
    failedRequests,
  }
}

/**
 * Transform a raw Gmail message response to the record format
 */
function transformMessage(message: GmailMessage): any {
  return {
    historyId: message.historyId,
    id: message.id,
    internalDate: message.internalDate,
    labelIds: message.labelIds,
    sizeEstimate: message.sizeEstimate,
    snippet: message.snippet,
    threadId: message.threadId,
    headers: message.payload?.headers || [],
    _updated_at: new Date(parseInt(message.internalDate)).toISOString(),
  }
}

/**
 * Gmail Messages model handler
 * Implements the ModelHandler interface for Gmail Messages
 * Only fetches metadata - no body text extraction
 */
export const gmailMessagesHandler: ModelHandler & {
  fetchRecords: (params: {
    syncConfig: SyncConfig
    stream: { identifier: string }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }) => Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: GmailFailedRequest[]
  }>
} = {
  tableName: 'gmail_messages',

  /**
   * One stream, identified by the authorized mailbox's own address.
   *
   * This exists purely so the landed rows carry WHICH mailbox they came
   * from. `transformRecords` fills `_stream_id` from the stream identifier
   * and `_account` from `stream.metadata.userEmail`, and the dbt layer keys
   * on both: `gmail_messages_by_account` is unique on
   * (`gmail_message_id`, `_account`), and `gmail_messages` builds its
   * per-account `gmail_message_ids` / `gmail_thread_ids` / `label_ids` maps
   * keyed on `_stream_id`. Without discovery this model ran as a single
   * non-streamable `default` stream, so every row landed with
   * `_stream_id = 'default'` and `_account = NULL` — indistinguishable from
   * any other mailbox connected the same way, and colliding on the
   * by-account grain. The domain-wide-delegation path (WorkspaceGmailMessages)
   * has always emitted one stream per user; this brings the OAuth path to the
   * same envelope.
   *
   * Deliberately THROWS rather than falling back to a placeholder: landing
   * mis-attributed rows is the failure this is fixing, and a NULL account is
   * silent where a failed sync is not.
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }): Promise<
    Array<{
      streamIdentifier: string
      streamMetadata?: any
    }>
  > {
    const secretKey = getNangoSecretKey(
      syncConfig.source.nangoConnection?.nangoEnvironment,
    )

    if (
      !syncConfig.source.nangoConnection?.nangoProviderConnectionId ||
      !syncConfig.source.nangoConnection?.providerConfigKey ||
      !secretKey
    ) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

    const profile = await makeNangoProxyRequest({
      connectionId: syncConfig.source.nangoConnection.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection.providerConfigKey,
      endpoint: '/gmail/v1/users/me/profile',
      params: {},
      secretKey,
      retries: 3,
      retryOn: GMAIL_RETRY_ON,
    })

    const emailAddress =
      typeof profile?.emailAddress === 'string'
        ? profile.emailAddress.trim().toLowerCase()
        : ''

    if (!emailAddress) {
      throw new Error(
        'Gmail stream discovery: users/me/profile returned no emailAddress; ' +
          'refusing to sync rather than land messages with no mailbox attribution',
      )
    }

    console.log(`📧 Gmail: discovered mailbox ${emailAddress}`)
    return [
      {
        streamIdentifier: emailAddress,
        streamMetadata: { userEmail: emailAddress },
      },
    ]
  },

  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    syncToken,
    lastSyncTimestamp,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: { identifier: string }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: GmailFailedRequest[]
  }> {
    const secretKey = getNangoSecretKey(
      syncConfig.source.nangoConnection?.nangoEnvironment,
    )

    if (
      !syncConfig.source.nangoConnection?.nangoProviderConnectionId ||
      !syncConfig.source.nangoConnection?.providerConfigKey ||
      !secretKey
    ) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

    console.log(
      `📧 Gmail fetchRecords: syncToken=${syncToken || 'none'}, pageToken=${pageToken || 'none'}, lastSyncTimestamp=${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'none'}`,
    )

    // Sticky recovery routing — see RECOVERY_PAGE_TOKEN_PREFIX. Every page
    // of an expired-history recovery must bypass the incremental path.
    if (pageToken?.startsWith(RECOVERY_PAGE_TOKEN_PREFIX)) {
      return markRecoveryPages(
        await fetchRecordsFull({
          syncConfig,
          pageToken: pageToken.slice(RECOVERY_PAGE_TOKEN_PREFIX.length),
          limit,
          secretKey,
          afterTimestamp: lastSyncTimestamp,
        }),
      )
    }

    if (syncToken) {
      try {
        return await fetchRecordsIncremental({
          syncConfig,
          pageToken,
          syncToken,
          limit,
          secretKey,
        })
      } catch (error) {
        // Self-heal an expired history ID instead of wedging the stream:
        // an expired token can never un-expire, so without this the stream
        // fails identically on every scheduled run forever. Recover with a
        // bounded timestamp sync from the last completed sync — NOT a
        // whole-mailbox pull. Only from page one: a mid-pagination
        // history.list pageToken can't seed messages.list.
        if (error instanceof GmailHistoryExpiredError && !pageToken) {
          console.warn(
            `🔁 Gmail: history ID expired — recovering via timestamp sync (floor: ${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'source lookback config'})`,
          )
          return markRecoveryPages(
            await fetchRecordsFull({
              syncConfig,
              pageToken: null,
              limit,
              secretKey,
              afterTimestamp: lastSyncTimestamp,
            }),
          )
        }
        throw error
      }
    }

    // Use lastSyncTimestamp for recovery if no syncToken is available
    // This allows resuming from where the last sync started
    return fetchRecordsFull({
      syncConfig,
      pageToken,
      limit,
      secretKey,
      afterTimestamp: lastSyncTimestamp,
    })
  },

  buildApiRequest(
    pageToken: string | null,
    syncToken: string | null,
    lookbackLimits?: {
      sync_lookback_token_limit?: string
      sync_lookback_timestamp_limit?: string
      sync_lookforward_timestamp?: string
    },
  ): {
    endpoint: string
    params: Record<string, any>
  } {
    return buildApiRequest({ pageToken, syncToken, lookbackLimits })
  },

  /**
   * Retry a failed request
   * Takes the request blob that was stored when the request failed
   * and attempts to fetch the message again
   */
  async retryRequest({
    request,
    syncConfig,
  }: {
    request: GmailFailedRequest
    syncConfig: SyncConfig
  }): Promise<any> {
    const secretKey = getNangoSecretKey(
      syncConfig.source.nangoConnection?.nangoEnvironment,
    )

    if (
      !syncConfig.source.nangoConnection?.nangoProviderConnectionId ||
      !syncConfig.source.nangoConnection?.providerConfigKey ||
      !secretKey
    ) {
      throw new Error(
        'Missing required metadata: nangoProviderConnectionId, providerConfigKey, secretKey',
      )
    }

    console.log(`🔄 Gmail: Retrying request for message ${request.messageId}`)

    const fetchResult = await fetchSingleGmailMessage({
      messageId: request.messageId,
      threadId: request.threadId,
      syncConfig,
      secretKey,
      skipOnKnownErrors: false,
    })
    if (!fetchResult.message) {
      throw new Error(
        `Gmail retry returned no message for ${request.messageId}`,
      )
    }

    console.log(`✅ Gmail: Successfully retried message ${request.messageId}`)

    // Transform and return the record
    return transformMessage(fetchResult.message)
  },
}
