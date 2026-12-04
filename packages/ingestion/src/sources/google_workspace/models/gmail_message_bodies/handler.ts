
import { processInBatches } from '../../../../utils/batchRequests'
import { ModelHandler, SyncConfig } from '../../../types'
import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'
import { parseWorkspaceGmailMessageBody } from './parser'
import {
  buildGmailBodiesListQuery,
  parseGmailBodiesOption,
  type GmailBodiesOption,
} from './option'
import type { HandlerContext } from '../../../../types'

// DEPENDENCY-TABLE MODE (no `source.config.gmailBodies`): the two warehouse
// reads below are Postgres ports of the monorepo's BigQuery statements. This
// tenant runs option mode only, so that path is ported but unexercised.
const TABLE_REF_RE = /^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/i

function safeTableRef(table: string): string {
  const cleaned = table.replace(/`/g, '')
  if (!TABLE_REF_RE.test(cleaned)) {
    throw new Error(`dependencyTargetTable is not a schema.table name: ${table}`)
  }
  return cleaned
}

interface WorkspaceBodyTargetRow {
  message_id_header: string
  gmail_account_email: string
  gmail_account_message_id: string
}

export interface WorkspaceGmailBodyFailedRequest {
  type: 'direct_api'
  messageId: string
  userEmail: string
  endpoint: string
  params: Record<string, any>
  baseUrl: string
  error: string
  errorCode?: string
}

function parseOffsetFromPageToken({
  pageToken,
}: {
  pageToken: string | null
}): number {
  if (!pageToken) return 0
  const offset = Number.parseInt(pageToken, 10)
  return Number.isFinite(offset) && offset >= 0 ? offset : 0
}

function extractErrorCode({
  message,
}: {
  message?: string
}): string | undefined {
  if (!message) return undefined
  const match = message.match(/\b(4\d{2}|5\d{2})\b/)
  return match ? match[1] : undefined
}

export function isSkippableMessageFetchError({
  message,
}: {
  message?: string
}): boolean {
  if (!message) return false
  // A quota 403 is NOT a skippable message. Gmail reports per-minute quota
  // exhaustion as 403 with `reason: rateLimitExceeded`, which is shaped
  // exactly like the "this message is forbidden" 403 this function is meant
  // to swallow. Swallowing it would turn an exhausted quota into a silently
  // short sync — every remaining message on the page dropped and recorded as
  // individually inaccessible — instead of a failure anyone would notice.
  // Let it propagate; Nango's retryOn backs it off first.
  if (/rateLimitExceeded|Quota exceeded|RATE_LIMIT_EXCEEDED/i.test(message)) {
    return false
  }
  return (
    message.includes('404') ||
    message.includes('400') ||
    message.includes('403') ||
    message.includes('410') ||
    message.includes('Precondition') ||
    message.includes('failedPrecondition')
  )
}

function normalizeTargetRows({
  rows,
}: {
  rows: any[]
}): WorkspaceBodyTargetRow[] {
  return rows
    .map((row) => ({
      message_id_header: row.message_id_header,
      gmail_account_email: row.gmail_account_email,
      gmail_account_message_id: row.gmail_account_message_id,
    }))
    .filter(
      (row) =>
        typeof row.message_id_header === 'string' &&
        typeof row.gmail_account_email === 'string' &&
        typeof row.gmail_account_message_id === 'string',
    )
}

async function queryDistinctTargetAccounts({
  ctx,
  syncConfig,
  dependencyTargetTable,
}: {
  ctx: HandlerContext | undefined
  syncConfig: SyncConfig
  dependencyTargetTable: string
}): Promise<string[]> {
  if (!ctx) {
    throw new Error(
      'WorkspaceGmailMessageBodies handler requires warehouse access (ctx.warehouse)',
    )
  }
  const table = safeTableRef(dependencyTargetTable)
  const result = await ctx.warehouse.executeQuery({
    query: `
      select distinct gmail_account_email
      from ${table}
      where gmail_account_email is not null
      order by gmail_account_email
    `,
  })
  return (result.data as any[])
    .map((row) => row.gmail_account_email)
    .filter(
      (email: any): email is string =>
        typeof email === 'string' && email.length > 0,
    )
}

async function loadTargetRowsFromWarehouse({
  ctx,
  syncConfig,
  dependencyTargetTable,
  gmailAccountEmail,
  limit,
  offset,
}: {
  ctx: HandlerContext | undefined
  syncConfig: SyncConfig
  dependencyTargetTable: string
  gmailAccountEmail: string
  limit: number
  offset: number
}): Promise<WorkspaceBodyTargetRow[]> {
  if (!ctx) {
    throw new Error(
      'WorkspaceGmailMessageBodies handler requires warehouse access (ctx.warehouse)',
    )
  }
  const table = safeTableRef(dependencyTargetTable)
  const result = await ctx.warehouse.executeQuery({
    query: `
      select
        message_id_header,
        gmail_account_email,
        gmail_account_message_id
      from ${table}
      where gmail_account_email = @gmailAccountEmail
      order by message_id_header collate "C"
      limit ${Math.max(1, Math.trunc(limit))}
      offset ${Math.max(0, Math.trunc(offset))}
    `,
    parameters: { gmailAccountEmail },
  })
  return normalizeTargetRows({ rows: result.data as any[] })
}

async function loadTargetRows({
  ctx,
  syncConfig,
  stream,
  pageToken,
  limit,
}: {
  ctx: HandlerContext | undefined
  syncConfig: SyncConfig
  stream: { identifier: string; metadata?: any }
  pageToken: string | null
  limit: number
}): Promise<WorkspaceBodyTargetRow[]> {
  const offset = parseOffsetFromPageToken({ pageToken })
  const targetRowsOverride = stream.metadata?.targetRowsOverride
  const userEmail = stream.metadata?.userEmail || stream.identifier

  if (Array.isArray(targetRowsOverride)) {
    return normalizeTargetRows({ rows: targetRowsOverride })
      .filter((row) => row.gmail_account_email === userEmail)
      .slice(offset, offset + limit)
  }

  const dependencyTargetTable = syncConfig.source.config?.dependencyTargetTable
  if (!dependencyTargetTable) {
    throw new Error(
      'Missing source.config.dependencyTargetTable for WorkspaceGmailMessageBodies sync',
    )
  }

  return loadTargetRowsFromWarehouse({
    ctx,
    syncConfig,
    dependencyTargetTable,
    gmailAccountEmail: userEmail,
    limit,
    offset,
  })
}

export function findHeader({
  headers,
  name,
}: {
  headers: any
  name: string
}): string | null {
  if (!Array.isArray(headers)) return null
  const wanted = name.toLowerCase()
  for (const h of headers) {
    if (typeof h?.name === 'string' && h.name.toLowerCase() === wanted) {
      return typeof h.value === 'string' ? h.value : null
    }
  }
  return null
}

/**
 * One landed body record. Same keys as the `gmail_message_body` enricher
 * writes, so a dbt model can read either producer the same way.
 */
export function toBodyRecord({
  messageResponse,
  userEmail,
  messageIdHeader,
  gmailMessageId,
  fetchedAt,
}: {
  messageResponse: any
  userEmail: string
  messageIdHeader: string | null
  gmailMessageId: string
  fetchedAt: string
}) {
  const parsedBody = parseWorkspaceGmailMessageBody({
    payload: messageResponse.payload,
  })
  const internalDateMs = Number.parseInt(messageResponse.internalDate ?? '', 10)
  const internalDate = Number.isFinite(internalDateMs)
    ? new Date(internalDateMs).toISOString()
    : null
  return {
    message_id_header: messageIdHeader,
    gmail_account_email: userEmail,
    gmail_account_message_id: gmailMessageId,
    fetched_by_account: userEmail,
    fetched_at: fetchedAt,
    internal_date: internalDate,
    body_plain: parsedBody.bodyPlain,
    body_html: parsedBody.bodyHtml,
    body_text_from_html: parsedBody.bodyTextFromHtml,
    attachments_meta: parsedBody.attachmentsMeta,
    body_size_bytes: parsedBody.bodySizeBytes,
    body_truncated_at_bytes: parsedBody.bodyTruncatedAtBytes,
    _updated_at: internalDate ?? fetchedAt,
  }
}

/**
 * Option mode: list the mailbox itself (messages.list with an `after:` floor)
 * and fetch each message in full. No warehouse read, no dependency table —
 * the Gmail API is the source of truth for "what arrived since the floor".
 * Gmail's own page token drives pagination.
 */
async function fetchRecordsFromMailbox({
  syncConfig,
  userEmail,
  accessToken,
  option,
  pageToken,
  lastSyncTimestamp,
  limit,
}: {
  syncConfig: SyncConfig
  userEmail: string
  accessToken: string
  option: GmailBodiesOption
  pageToken: string | null
  lastSyncTimestamp?: number | null
  limit: number
}): Promise<{
  records: any[]
  nextPageToken: string | null
  nextSyncToken: string | null
  hasMore: boolean
  failedRequests: WorkspaceGmailBodyFailedRequest[]
}> {
  const baseUrl = 'https://www.googleapis.com'
  const connectionId =
    syncConfig.source.nangoConnection!.nangoProviderConnectionId
  const providerConfigKey = syncConfig.source.nangoConnection!.providerConfigKey

  const q = buildGmailBodiesListQuery({ option, lastSyncTimestamp })
  console.log(
    `📧 Workspace Gmail bodies: listing ${userEmail} with q="${q}" (pageToken=${pageToken || 'none'})`,
  )
  const listResponse = await makeDirectApiRequestWithRetries({
    connectionId,
    providerConfigKey,
    endpoint: '/gmail/v1/users/me/messages',
    params: {
      q,
      maxResults: limit,
      ...(pageToken ? { pageToken } : {}),
    },
    accessToken,
    baseUrl,
    maxRetries: 5,
  })

  const messageIds: Array<{ id: string; threadId?: string }> =
    listResponse.messages || []
  const failedRequests: WorkspaceGmailBodyFailedRequest[] = []
  const fetchedAt = new Date().toISOString()
  const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))

  const records = (
    await processInBatches({
      items: messageIds,
      processor: async (msg) => {
        const endpoint = `/gmail/v1/users/me/messages/${msg.id}`
        const params = { format: 'full' }
        try {
          const messageResponse = await makeDirectApiRequestWithRetries({
            connectionId,
            providerConfigKey,
            endpoint,
            params,
            accessToken,
            baseUrl,
            maxRetries: 5,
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
          if (isSkippableMessageFetchError({ message: error.message })) {
            failedRequests.push({
              type: 'direct_api',
              messageId: msg.id,
              userEmail,
              endpoint,
              params,
              baseUrl,
              error: error.message?.substring(0, 500) || 'Unknown error',
              errorCode: extractErrorCode({ message: error.message }),
            })
            return null
          }
          throw error
        }
      },
      concurrency,
      batchDelayMs: 0,
    })
  ).filter((record): record is NonNullable<typeof record> => record !== null)

  const hasMore = !!listResponse.nextPageToken
  console.log(
    `📧 Workspace Gmail bodies: ${records.length}/${messageIds.length} bodies for ${userEmail}, hasMore=${hasMore}`,
  )
  return {
    records,
    nextPageToken: listResponse.nextPageToken || null,
    nextSyncToken: null,
    hasMore,
    failedRequests,
  }
}

export const workspaceGmailMessageBodiesHandler: ModelHandler & {
  fetchRecords: (params: {
    ctx?: HandlerContext
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: any }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }) => Promise<{
    records: any[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
    failedRequests?: WorkspaceGmailBodyFailedRequest[]
  }>
} = {
  // NOT `gmail_message_bodies`: the `gmail_message_body` enricher already
  // lands that name in the same dataset with the BBP column set, and a
  // landing table can't hold both shapes.
  tableName: 'gmail_message_contents',

  async discoverStreams({
    ctx,
    syncConfig,
  }: {
    ctx?: HandlerContext
    syncConfig: SyncConfig
  }): Promise<Array<{ streamIdentifier: string; streamMetadata?: any }>> {
    // Option mode: the configured mailboxes ARE the streams.
    const option = parseGmailBodiesOption({
      sourceConfig: syncConfig.source.config,
    })
    if (option) {
      return option.accounts.map((userEmail) => ({
        streamIdentifier: userEmail,
        streamMetadata: { userEmail },
      }))
    }

    const dependencyTargetTable =
      syncConfig.source.config?.dependencyTargetTable
    if (!dependencyTargetTable) {
      throw new Error(
        'Missing source.config.dependencyTargetTable for WorkspaceGmailMessageBodies sync',
      )
    }
    const accounts = await queryDistinctTargetAccounts({
      ctx,
      syncConfig,
      dependencyTargetTable,
    })
    return accounts.map((userEmail) => ({
      streamIdentifier: userEmail,
      streamMetadata: { userEmail },
    }))
  },

  async fetchRecords({
    ctx,
    syncConfig,
    stream,
    pageToken,
    syncToken,
    lastSyncTimestamp,
    limit,
  }: {
    ctx?: HandlerContext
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
    failedRequests?: WorkspaceGmailBodyFailedRequest[]
  }> {
    void syncToken

    const userEmail = stream.metadata?.userEmail || stream.identifier
    if (!userEmail) {
      throw new Error(
        'Missing userEmail for WorkspaceGmailMessageBodies stream',
      )
    }

    const accessToken =
      stream.metadata?.accessTokenOverride ||
      (await generateAccessTokenForUser({
        syncConfig,
        userEmail,
        scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      }))

    const option = parseGmailBodiesOption({
      sourceConfig: syncConfig.source.config,
    })
    if (option) {
      return fetchRecordsFromMailbox({
        syncConfig,
        userEmail,
        accessToken,
        option,
        pageToken,
        lastSyncTimestamp,
        limit,
      })
    }

    const targetRows = await loadTargetRows({
      ctx,
      syncConfig,
      stream,
      pageToken,
      limit,
    })
    const messageResponseById = stream.metadata?.messageResponseById as
      Record<string, any> | undefined

    const failedRequests: WorkspaceGmailBodyFailedRequest[] = []
    if (targetRows.length === 0) {
      return {
        records: [],
        nextPageToken: null,
        nextSyncToken: null,
        hasMore: false,
        failedRequests,
      }
    }

    const concurrency = Math.min(10, Math.max(3, Math.floor(limit / 10)))
    const baseUrl = 'https://www.googleapis.com'
    const fetchedAt = new Date().toISOString()

    const records = (
      await processInBatches({
        items: targetRows,
        processor: async (targetRow) => {
          const endpoint = `/gmail/v1/users/me/messages/${targetRow.gmail_account_message_id}`
          const params = { format: 'full' }
          try {
            const messageResponse =
              messageResponseById?.[targetRow.gmail_account_message_id] ||
              (await makeDirectApiRequestWithRetries({
                connectionId:
                  syncConfig.source.nangoConnection!.nangoProviderConnectionId,
                providerConfigKey:
                  syncConfig.source.nangoConnection!.providerConfigKey,
                endpoint,
                params,
                accessToken,
                baseUrl,
                maxRetries: 5,
              }))

            return toBodyRecord({
              messageResponse,
              userEmail: targetRow.gmail_account_email,
              messageIdHeader: targetRow.message_id_header,
              gmailMessageId: targetRow.gmail_account_message_id,
              fetchedAt,
            })
          } catch (error: any) {
            if (isSkippableMessageFetchError({ message: error.message })) {
              failedRequests.push({
                type: 'direct_api',
                messageId: targetRow.gmail_account_message_id,
                userEmail,
                endpoint,
                params,
                baseUrl,
                error: error.message?.substring(0, 500) || 'Unknown error',
                errorCode: extractErrorCode({ message: error.message }),
              })
              return null
            }
            throw error
          }
        },
        concurrency,
        batchDelayMs: 0,
      })
    ).filter((record): record is NonNullable<typeof record> => record !== null)

    const currentOffset = parseOffsetFromPageToken({ pageToken })
    const hasMore = targetRows.length === limit

    return {
      records,
      nextPageToken: hasMore ? String(currentOffset + targetRows.length) : null,
      nextSyncToken: null,
      hasMore,
      failedRequests,
    }
  },

  buildApiRequest(pageToken: string | null): {
    endpoint: string
    params: Record<string, any>
  } {
    return {
      endpoint: '/dependency-target-table',
      params: { pageToken },
    }
  },
}
