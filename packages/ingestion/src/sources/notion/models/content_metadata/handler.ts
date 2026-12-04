
import { ModelHandler, SyncConfig } from '../../../types'
import { NotionSearchResponse, NotionSearchResult } from './types'

import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'

const NOTION_SEARCH_PAGE_SIZE = 100

// Buffer applied to lastSyncTimestamp before using it as the
// last_edited_time cutoff. Same rationale as the databases handler:
// covers prior-sync failures and clock skew at the cost of a few duplicate
// upserts.
const INCREMENTAL_CUTOFF_BUFFER_MS = 60 * 60 * 1000 // 1 hour

function getNangoCreds({ syncConfig }: { syncConfig: SyncConfig }) {
  const secretKey = process.env.NANGO_SECRET_KEY
  const conn = syncConfig.source.nangoConnection
  if (
    !conn?.nangoProviderConnectionId ||
    !conn.providerConfigKey ||
    !secretKey
  ) {
    throw new Error(
      'Notion content_metadata handler requires nangoProviderConnectionId, providerConfigKey, and NANGO_SECRET_KEY',
    )
  }
  return {
    connectionId: conn.nangoProviderConnectionId,
    providerConfigKey: conn.providerConfigKey,
    secretKey,
  }
}

/**
 * Fetch a page of /v1/search results — pages and databases the integration has
 * access to, top-level metadata only (no row contents). Used to enumerate
 * databases for the Databases stream and as a snapshot of the workspace.
 */
export const notionContentMetadataHandler: ModelHandler = {
  tableName: 'content_metadata',

  async fetchRecords({ syncConfig, pageToken, lastSyncTimestamp, limit }) {
    const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
      syncConfig,
    })

    const data: Record<string, any> = {
      page_size: Math.min(
        limit || NOTION_SEARCH_PAGE_SIZE,
        NOTION_SEARCH_PAGE_SIZE,
      ),
    }
    if (pageToken) {
      data.start_cursor = pageToken
    }

    // Notion's /v1/search does not accept a last_edited_time filter, but it
    // does accept a sort. Walk newest-first so we can short-circuit
    // pagination as soon as we hit a record older than the cutoff.
    const cutoffMs = lastSyncTimestamp
      ? lastSyncTimestamp - INCREMENTAL_CUTOFF_BUFFER_MS
      : null
    if (cutoffMs !== null) {
      data.sort = { direction: 'descending', timestamp: 'last_edited_time' }
    }

    const response = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: '/v1/search',
      method: 'POST',
      data,
      secretKey,
    })) as NotionSearchResponse

    const results = response.results || []

    // Incremental short-circuit: drop any result older than the cutoff.
    // Because results are sorted desc by last_edited_time, hitting any
    // stale record means subsequent pages are even older — so we also
    // signal hasMore=false. Filtering (vs. slicing at the first stale index)
    // is robust to the rare case of a missing/unparseable timestamp landing
    // mid-page; we still drop it but keep the surrounding fresh records.
    let kept: NotionSearchResult[] = results
    let hasMore = response.has_more === true
    let nextPageToken: string | null = response.next_cursor || null
    let shortCircuited = false
    if (cutoffMs !== null) {
      kept = results.filter((r) => parseLastEditedMs({ result: r }) > cutoffMs)
      if (kept.length < results.length) {
        hasMore = false
        nextPageToken = null
        shortCircuited = true
      }
    }

    const mode = cutoffMs !== null ? 'incremental' : 'full'
    console.log(
      `📓 Notion content_metadata [${mode}]: fetched ${results.length}, kept ${kept.length} (has_more=${response.has_more}${shortCircuited ? ', short-circuited' : ''})`,
    )

    return {
      records: kept.map((r: NotionSearchResult) =>
        transformResult({ result: r }),
      ),
      nextPageToken,
      nextSyncToken: null,
      hasMore,
    }
  },

  buildApiRequest(pageToken) {
    const data: Record<string, any> = { page_size: NOTION_SEARCH_PAGE_SIZE }
    if (pageToken) data.start_cursor = pageToken
    return { endpoint: '/v1/search', params: data }
  },
}

// Returns the result's last_edited_time as ms-since-epoch, or 0 if missing
// or unparseable. 0 ensures any record without a timestamp is treated as
// "infinitely old" and triggers short-circuit — safer than letting it pass.
function parseLastEditedMs({ result }: { result: NotionSearchResult }): number {
  const raw = result.last_edited_time
  if (!raw) return 0
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : 0
}

function transformResult({
  result,
}: {
  result: NotionSearchResult
}): Record<string, any> {
  return {
    id: result.id,
    object: result.object,
    parent: result.parent ?? null,
    created_time: result.created_time ?? null,
    last_edited_time: result.last_edited_time ?? null,
    archived: result.archived ?? false,
    url: result.url ?? null,
    title: result.title ?? null,
    properties: result.properties ?? null,
    icon: result.icon ?? null,
    cover: result.cover ?? null,
  }
}
