
// Google Workspace Gmail Messages model handler
// Uses domain-wide delegation to fetch messages for all workspace users
// Fetches metadata only (no body text) for performance

import {
  GmailHistoryExpiredError,
  RECOVERY_OVERLAP_MS,
  RECOVERY_PAGE_TOKEN_PREFIX,
  gmailMessagesHandler,
  markRecoveryPages,
} from '../../../gmail/models/messages/handler'
import { ModelHandler, SyncConfig } from '../../../types'

import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequest } from '../../../../nango/nangoAuth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'
import { processInBatches } from '../../../../utils/batchRequests'

// Re-export the error for use by other modules
export { GmailHistoryExpiredError }

/**
 * Failed request info for retry system
 * This is the shape of the request blob stored in failedIngestionRequests
 */
export interface WorkspaceGmailFailedRequest {
  type: 'direct_api'
  messageId: string
  threadId?: string
  userEmail: string
  endpoint: string
  params: Record<string, any>
  baseUrl: string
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

/**
 * Full sync: fetch all messages using messages.list with domain-wide delegation
 * @param afterTimestamp - Optional timestamp to filter messages (for recovery when no syncToken)
 */
async function fetchRecordsFullDWD({
  syncConfig,
  pageToken,
  limit,
  userEmail,
  accessToken,
  afterTimestamp,
}: {
  syncConfig: SyncConfig
  pageToken: string | null
  limit: number
  userEmail: string
  accessToken: string
  afterTimestamp?: number | null
}): Promise<{
  records: any[]
  nextPageToken: string | null
  nextSyncToken: string | null
  hasMore: boolean
  failedRequests: WorkspaceGmailFailedRequest[]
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
      `📧 Workspace Gmail: Performing recovery sync for ${userEmail} with floor: ${new Date(floor).toISOString()} (lastSync ${new Date(afterTimestamp).toISOString()} − 24h)`,
    )
  } else {
    console.log(`📧 Workspace Gmail: Performing full sync for ${userEmail}`)
  }

  // On the first page, capture the mailbox's CURRENT historyId from the
  // profile. Deriving the sync token only from fetched messages' historyIds
  // is fragile — a quiet mailbox's newest message can carry a historyId
  // already near the edge of Gmail's retention window, so the stored token
  // expires almost immediately and wedges the stream on the next
  // incremental. The profile id is authoritative "now". Fetched BEFORE
  // listing so messages arriving mid-sync sort above it and the next
  // incremental still picks them up. Best-effort: on failure we fall back
  // to the message-derived max, which is the pre-existing behavior.
  let profileHistoryId: string | null = null
  if (!pageToken) {
    try {
      const profile = await makeDirectApiRequestWithRetries({
        connectionId:
          syncConfig.source.nangoConnection!.nangoProviderConnectionId,
        providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
        endpoint: '/gmail/v1/users/me/profile',
        params: {},
        accessToken,
        baseUrl: 'https://www.googleapis.com',
        maxRetries: 3,
      })
      profileHistoryId = profile?.historyId ?? null
      console.log(
        `📧 Workspace Gmail: profile historyId for ${userEmail}: ${profileHistoryId}`,
      )
    } catch (error: any) {
      console.warn(
        `⚠️ Workspace Gmail: profile historyId fetch failed for ${userEmail} (falling back to message-derived token)`,
        { error: error.message?.substring(0, 300) },
      )
    }
  }

  // Build API request for full sync
  const apiRequest = gmailMessagesHandler.buildApiRequest(
    pageToken,
    null,
    lookbackLimits,
  )

  const listResponse = await makeDirectApiRequestWithRetries({
    connectionId: syncConfig.source.nangoConnection!.nangoProviderConnectionId,
    providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
    endpoint: apiRequest.endpoint,
    params: {
      ...apiRequest.params,
      maxResults: limit,
    },
    accessToken,
    baseUrl: 'https://www.googleapis.com',
    maxRetries: 5,
  })

  const messageIds = listResponse.messages || []
  console.log(`📬 Found ${messageIds.length} messages for ${userEmail}`)

  const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))
  const failedRequests: WorkspaceGmailFailedRequest[] = []

  // Fetch message metadata for each message ID
  const messageDetails = await processInBatches({
    items: messageIds,
    processor: async (msg: { id: string; threadId: string }, index: number) => {
      const endpoint = `/gmail/v1/users/me/messages/${msg.id}`
      const params = { format: 'full' }
      const baseUrl = 'https://www.googleapis.com'

      try {
        const messageResponse = await makeDirectApiRequestWithRetries({
          connectionId:
            syncConfig.source.nangoConnection!.nangoProviderConnectionId,
          providerConfigKey:
            syncConfig.source.nangoConnection!.providerConfigKey,
          endpoint,
          params,
          accessToken,
          baseUrl,
          maxRetries: 5,
        })
        return messageResponse
      } catch (error: any) {
        // Skip messages that fail to fetch (deleted, modified, or inaccessible)
        // but record them for potential retry
        const errorCode = extractErrorCode(error.message)
        if (
          error.message?.includes('404') ||
          error.message?.includes('400') ||
          error.message?.includes('403') ||
          error.message?.includes('Precondition') ||
          error.message?.includes('failedPrecondition')
        ) {
          console.warn(
            `⚠️ Workspace Gmail: Skipping message [${index + 1}/${messageIds.length}]`,
            {
              messageId: msg.id,
              threadId: msg.threadId,
              userEmail,
              endpoint,
              params,
              error: error.message?.substring(0, 500),
            },
          )
          // Record for retry
          failedRequests.push({
            type: 'direct_api',
            messageId: msg.id,
            threadId: msg.threadId,
            userEmail,
            endpoint,
            params,
            baseUrl,
            error: error.message?.substring(0, 500) || 'Unknown error',
            errorCode,
          })
          return null
        }
        // Re-throw unexpected errors
        console.error(`❌ Workspace Gmail: Unexpected error fetching message`, {
          messageId: msg.id,
          userEmail,
          endpoint,
          params,
          error: error.message,
        })
        throw error
      }
    },
    concurrency,
    batchDelayMs: 0,
  })

  // Filter out null values (skipped messages)
  const validMessages = messageDetails.filter((m: any): m is any => m !== null)

  if (failedRequests.length > 0) {
    console.warn(
      `⚠️ Workspace Gmail: ${failedRequests.length}/${messageIds.length} messages failed for ${userEmail} (${validMessages.length} succeeded)`,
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
    `📧 Workspace Gmail: nextSyncToken=${maxHistoryId} (profile=${profileHistoryId ?? 'n/a'})`,
  )

  // Transform records - metadata only
  const records = validMessages.map((message: any) => ({
    historyId: message.historyId,
    id: message.id,
    internalDate: message.internalDate,
    labelIds: message.labelIds,
    sizeEstimate: message.sizeEstimate,
    snippet: message.snippet,
    threadId: message.threadId,
    headers: message.payload?.headers || [],
    _updated_at: new Date(parseInt(message.internalDate)).toISOString(),
  }))

  const hasMore = !!listResponse.nextPageToken

  console.log(
    `📧 Workspace Gmail full sync: ${records.length} records, hasMore=${hasMore}, maxHistoryId=${maxHistoryId}`,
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
 * Incremental sync: fetch changed messages using history.list with domain-wide delegation
 */
async function fetchRecordsIncrementalDWD({
  syncConfig,
  pageToken,
  syncToken,
  limit,
  userEmail,
  accessToken,
}: {
  syncConfig: SyncConfig
  pageToken: string | null
  syncToken: string
  limit: number
  userEmail: string
  accessToken: string
}): Promise<{
  records: any[]
  nextPageToken: string | null
  nextSyncToken: string | null
  hasMore: boolean
  failedRequests: WorkspaceGmailFailedRequest[]
}> {
  console.log(
    `📧 Workspace Gmail: Performing incremental sync for ${userEmail}, startHistoryId=${syncToken}`,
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
    historyResponse = await makeDirectApiRequestWithRetries({
      connectionId:
        syncConfig.source.nangoConnection!.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
      endpoint: '/gmail/v1/users/me/history',
      params,
      accessToken,
      baseUrl: 'https://www.googleapis.com',
      maxRetries: 5,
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
      console.warn(
        `⚠️ Workspace Gmail: History API error - full refresh required`,
        {
          userEmail,
          syncToken,
          endpoint: '/gmail/v1/users/me/history',
          params,
          error: error.message?.substring(0, 500),
        },
      )
      throw new GmailHistoryExpiredError(
        `Gmail history ID ${syncToken} has expired for ${userEmail}. A full refresh is required.`,
      )
    }
    console.error(`❌ Workspace Gmail: Unexpected History API error`, {
      userEmail,
      syncToken,
      endpoint: '/gmail/v1/users/me/history',
      params,
      error: error.message,
    })
    throw error
  }

  // Extract message IDs from history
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
    `📧 Workspace Gmail incremental: Found ${addedMessageIds.size} changed messages for ${userEmail}`,
  )

  // If no messages changed, return empty with new historyId
  if (addedMessageIds.size === 0) {
    return {
      records: [],
      nextPageToken: historyResponse.nextPageToken || null,
      nextSyncToken: historyResponse.historyId || syncToken,
      hasMore: !!historyResponse.nextPageToken,
      failedRequests: [],
    }
  }

  const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))
  const messageIdArray = Array.from(addedMessageIds)
  const failedRequests: WorkspaceGmailFailedRequest[] = []

  const messageDetails = await processInBatches({
    items: messageIdArray,
    processor: async (msgId: string, index: number) => {
      const endpoint = `/gmail/v1/users/me/messages/${msgId}`
      const params = { format: 'full' }
      const baseUrl = 'https://www.googleapis.com'

      try {
        const messageResponse = await makeDirectApiRequestWithRetries({
          connectionId:
            syncConfig.source.nangoConnection!.nangoProviderConnectionId,
          providerConfigKey:
            syncConfig.source.nangoConnection!.providerConfigKey,
          endpoint,
          params,
          accessToken,
          baseUrl,
          maxRetries: 5,
        })
        return messageResponse
      } catch (error: any) {
        // Skip messages that fail to fetch (deleted, modified, or inaccessible)
        // but record them for potential retry
        const errorCode = extractErrorCode(error.message)
        if (
          error.message?.includes('404') ||
          error.message?.includes('400') ||
          error.message?.includes('403') ||
          error.message?.includes('Precondition') ||
          error.message?.includes('failedPrecondition')
        ) {
          console.warn(
            `⚠️ Workspace Gmail: Skipping message [${index + 1}/${messageIdArray.length}]`,
            {
              messageId: msgId,
              userEmail,
              endpoint,
              params,
              error: error.message?.substring(0, 500),
            },
          )
          // Record for retry
          failedRequests.push({
            type: 'direct_api',
            messageId: msgId,
            userEmail,
            endpoint,
            params,
            baseUrl,
            error: error.message?.substring(0, 500) || 'Unknown error',
            errorCode,
          })
          return null
        }
        console.error(`❌ Workspace Gmail: Unexpected error fetching message`, {
          messageId: msgId,
          userEmail,
          endpoint,
          params,
          error: error.message,
        })
        throw error
      }
    },
    concurrency,
    batchDelayMs: 0,
  })

  // Filter out null entries (deleted/skipped messages)
  const validMessages = messageDetails.filter((m: any) => m !== null)

  if (failedRequests.length > 0) {
    console.warn(
      `⚠️ Workspace Gmail: ${failedRequests.length}/${messageIdArray.length} messages failed for ${userEmail} (${validMessages.length} succeeded)`,
    )
  }

  // Transform records - metadata only
  const records = validMessages.map((message: any) => ({
    historyId: message.historyId,
    id: message.id,
    internalDate: message.internalDate,
    labelIds: message.labelIds,
    sizeEstimate: message.sizeEstimate,
    snippet: message.snippet,
    threadId: message.threadId,
    headers: message.payload?.headers || [],
    _updated_at: new Date(parseInt(message.internalDate)).toISOString(),
  }))

  const hasMore = !!historyResponse.nextPageToken

  console.log(
    `📧 Workspace Gmail incremental sync: ${records.length} records, hasMore=${hasMore}, newHistoryId=${historyResponse.historyId}`,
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
function transformMessage(message: any): any {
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
 * Google Workspace Gmail Messages model handler
 * Uses domain-wide delegation instead of Nango proxy
 */
export const workspaceGmailMessagesHandler: ModelHandler & {
  fetchRecords: (params: {
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: { userEmail?: string } }
    pageToken: string | null
    syncToken?: string | null
    limit: number
  }) => Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: WorkspaceGmailFailedRequest[]
  }>
} = {
  tableName: 'gmail_messages',

  /**
   * Fetch messages from Gmail API using domain-wide delegation
   * Supports incremental sync using historyId (stored as syncToken)
   * Stream identifier is the user email
   */
  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    syncToken,
    lastSyncTimestamp,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: {
      identifier: string
      metadata?: { userEmail?: string }
    }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: WorkspaceGmailFailedRequest[]
  }> {
    console.log(
      `📧 Workspace Gmail fetchRecords for user: ${stream.identifier}, syncToken=${syncToken || 'none'}, pageToken=${pageToken || 'none'}, lastSyncTimestamp=${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'none'}`,
    )

    // Extract user email from stream identifier or metadata
    const userEmail = stream.metadata?.userEmail || stream.identifier
    if (!userEmail) {
      throw new Error(
        `Missing userEmail for Gmail stream: ${stream.identifier}`,
      )
    }

    console.log(`👤 Using domain-wide delegation for user: ${userEmail}`)

    // Generate access token for this user using domain-wide delegation
    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    })

    // Sticky recovery routing: the workflow passes the SAME (expired)
    // syncToken to every page, so once page 1 has fallen back to a
    // timestamp sync, later pages must not re-enter the incremental path —
    // a messages.list pageToken cannot be replayed against history.list.
    // Recovery page tokens are prefix-marked so every page of a recovery
    // routes here regardless of syncToken.
    if (pageToken?.startsWith(RECOVERY_PAGE_TOKEN_PREFIX)) {
      return markRecoveryPages(
        await fetchRecordsFullDWD({
          syncConfig,
          pageToken: pageToken.slice(RECOVERY_PAGE_TOKEN_PREFIX.length),
          limit,
          userEmail,
          accessToken,
          afterTimestamp: lastSyncTimestamp,
        }),
      )
    }

    // Use incremental sync if we have a syncToken (historyId)
    if (syncToken) {
      try {
        return await fetchRecordsIncrementalDWD({
          syncConfig,
          pageToken,
          syncToken,
          limit,
          userEmail,
          accessToken,
        })
      } catch (error) {
        // Self-heal an expired history ID instead of wedging the stream:
        // an expired token can never un-expire, so without this the stream
        // fails identically on every scheduled run forever. Recover with a
        // bounded timestamp sync from the last completed sync — NOT a whole-
        // mailbox pull. Only from page one: a mid-pagination history.list
        // pageToken can't seed messages.list, so let the next run recover
        // from scratch instead.
        if (error instanceof GmailHistoryExpiredError && !pageToken) {
          console.warn(
            `🔁 Workspace Gmail: history ID expired for ${userEmail} — recovering via timestamp sync (floor: ${lastSyncTimestamp ? new Date(lastSyncTimestamp).toISOString() : 'source lookback config'})`,
          )
          return markRecoveryPages(
            await fetchRecordsFullDWD({
              syncConfig,
              pageToken: null,
              limit,
              userEmail,
              accessToken,
              afterTimestamp: lastSyncTimestamp,
            }),
          )
        }
        throw error
      }
    }

    // Full sync: use messages.list endpoint
    // Use lastSyncTimestamp for recovery if no syncToken is available
    return fetchRecordsFullDWD({
      syncConfig,
      pageToken,
      limit,
      userEmail,
      accessToken,
      afterTimestamp: lastSyncTimestamp,
    })
  },

  /**
   * Discover streams (users) for Gmail messages
   * Fetches users directly from Admin Directory API
   */
  async discoverStreams({ syncConfig }: { syncConfig: SyncConfig }): Promise<
    Array<{
      streamIdentifier: string
      streamMetadata?: any
    }>
  > {
    console.log('🔍 Discovering Gmail streams for all workspace users...')

    // Get admin email from config
    const adminEmail =
      syncConfig.source.config?.adminEmail

    if (!adminEmail) {
      throw new Error('adminEmail is required in syncConfig.source.config')
    }

    // Extract domain from admin email
    const domain = adminEmail.split('@')[1]
    if (!domain) {
      throw new Error(`Invalid admin email format: ${adminEmail}`)
    }

    // Generate access token for admin to fetch users
    const adminAccessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: adminEmail,
      scopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly'],
    })

    // Fetch all users from Admin Directory API
    console.log(`👥 Fetching users from domain: ${domain}`)
    const users: Array<{ primaryEmail: string; suspended?: boolean }> = []
    let pageToken: string | null = null

    do {
      const usersResponse = await makeDirectApiRequest({
        endpoint: '/admin/directory/v1/users',
        params: {
          domain,
          maxResults: 500,
          projection: 'full',
          orderBy: 'email',
          ...(pageToken ? { pageToken } : {}),
        },
        accessToken: adminAccessToken,
        baseUrl: 'https://admin.googleapis.com',
      })

      if (usersResponse.users) {
        users.push(...usersResponse.users)
      }

      pageToken = usersResponse.nextPageToken || null
    } while (pageToken)

    console.log(`✅ Found ${users.length} users in workspace`)

    // Create one stream per user (Gmail is non-streamable per user)
    const streams = users
      .filter((user) => !user.suspended) // Skip suspended users
      .map((user) => ({
        streamIdentifier: user.primaryEmail, // User email is the stream identifier
        streamMetadata: {
          userEmail: user.primaryEmail,
        },
      }))

    console.log(
      `✅ Discovered ${streams.length} Gmail streams (one per active user)`,
    )
    return streams
  },

  /**
   * Build API request configuration (reuse from gmail handler)
   */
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
    return gmailMessagesHandler.buildApiRequest(
      pageToken,
      syncToken,
      lookbackLimits,
    )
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
    request: WorkspaceGmailFailedRequest
    syncConfig: SyncConfig
  }): Promise<any> {
    console.log(
      `🔄 Workspace Gmail: Retrying request for message ${request.messageId} (user: ${request.userEmail})`,
    )

    // Generate access token for the user using domain-wide delegation
    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: request.userEmail,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    })

    // Make the API request
    const messageResponse = await makeDirectApiRequestWithRetries({
      connectionId:
        syncConfig.source.nangoConnection!.nangoProviderConnectionId,
      providerConfigKey: syncConfig.source.nangoConnection!.providerConfigKey,
      endpoint: request.endpoint,
      params: request.params,
      accessToken,
      baseUrl: request.baseUrl,
      maxRetries: 5,
    })

    console.log(
      `✅ Workspace Gmail: Successfully retried message ${request.messageId}`,
    )

    // Transform and return the record
    return transformMessage(messageResponse)
  },
}
