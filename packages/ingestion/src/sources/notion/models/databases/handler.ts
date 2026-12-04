
import { ModelHandler, SyncConfig } from '../../../types'
import {
  NotionDatabaseQueryResponse,
  NotionDatabasesStreamMetadata,
  NotionPage,
  NotionSearchResult,
} from './types'

import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'

const NOTION_QUERY_PAGE_SIZE = 100
const NOTION_DATABASE_DISCOVERY_PAGE_SIZE = 100

// Buffer applied to lastSyncTimestamp before using it as the
// last_edited_time cutoff. Covers two failure modes:
//   1. The previous sync may have failed mid-stream, in which case we want
//      to re-pull anything the failed run might have missed.
//   2. Clock skew between the worker and Notion's servers.
// Cost: a small number of duplicate upserts per sync. Cheap.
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
      'Notion databases handler requires nangoProviderConnectionId, providerConfigKey, and NANGO_SECRET_KEY',
    )
  }
  return {
    connectionId: conn.nangoProviderConnectionId,
    providerConfigKey: conn.providerConfigKey,
    secretKey,
  }
}

/**
 * Walk /v1/search filtered to databases until exhausted. One stream per
 * database; the streamMetadata carries databaseId + a few descriptors
 * (title, path) so they can be re-emitted alongside each row in
 * `transformPage` without an extra lookup.
 */
export async function discoverNotionDatabases({
  syncConfig,
}: {
  syncConfig: SyncConfig
}): Promise<
  Array<{
    streamIdentifier: string
    streamMetadata: NotionDatabasesStreamMetadata
  }>
> {
  const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
    syncConfig,
  })

  const databases: Array<{
    streamIdentifier: string
    streamMetadata: NotionDatabasesStreamMetadata
  }> = []
  let cursor: string | null = null

  for (let pageNum = 0; pageNum < 100; pageNum++) {
    const data: Record<string, any> = {
      page_size: NOTION_DATABASE_DISCOVERY_PAGE_SIZE,
      filter: { value: 'database', property: 'object' },
    }
    if (cursor) data.start_cursor = cursor

    const resp = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: '/v1/search',
      method: 'POST',
      data,
      secretKey,
    })) as {
      results: NotionSearchResult[]
      next_cursor: string | null
      has_more: boolean
    }

    for (const db of resp.results) {
      if (db.object !== 'database') continue
      databases.push({
        streamIdentifier: db.id,
        streamMetadata: {
          databaseId: db.id,
          databaseTitle: extractPlainTitle({ title: db.title }),
          databasePath: null,
        },
      })
    }
    if (!resp.has_more || !resp.next_cursor) break
    cursor = resp.next_cursor
  }

  console.log(`📓 Notion: discovered ${databases.length} databases`)
  return databases
}

function extractPlainTitle({ title }: { title: any }): string | null {
  if (!Array.isArray(title)) return null
  return title.map((t: any) => t?.plain_text ?? '').join('') || null
}

export const notionDatabasesHandler: ModelHandler = {
  tableName: 'databases',

  discoverStreams: discoverNotionDatabases,

  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    lastSyncTimestamp,
    limit,
  }) {
    const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
      syncConfig,
    })

    const meta = stream.metadata as NotionDatabasesStreamMetadata | undefined
    if (!meta?.databaseId) {
      throw new Error(
        `Notion databases.fetchRecords missing stream.metadata.databaseId for stream ${stream.identifier}`,
      )
    }

    const data: Record<string, any> = {
      page_size: Math.min(
        limit || NOTION_QUERY_PAGE_SIZE,
        NOTION_QUERY_PAGE_SIZE,
      ),
    }
    if (pageToken) data.start_cursor = pageToken

    // Server-side filter: only pull pages edited since the last sync (minus a
    // safety buffer). On initial sync (no lastSyncTimestamp), pull everything.
    if (lastSyncTimestamp) {
      const cutoffIso = new Date(
        lastSyncTimestamp - INCREMENTAL_CUTOFF_BUFFER_MS,
      ).toISOString()
      data.filter = {
        timestamp: 'last_edited_time',
        last_edited_time: { on_or_after: cutoffIso },
      }
      // Sort newest first so paginating mostly hits relevant data quickly,
      // and so that downstream upserts process in a sensible order.
      data.sorts = [{ timestamp: 'last_edited_time', direction: 'descending' }]
    }

    const response = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: `/v1/databases/${meta.databaseId}/query`,
      method: 'POST',
      data,
      secretKey,
    })) as NotionDatabaseQueryResponse

    const pages = response.results || []
    const mode = lastSyncTimestamp ? 'incremental' : 'full'
    console.log(
      `📓 Notion db ${meta.databaseId} (${meta.databaseTitle ?? 'untitled'}) [${mode}]: fetched ${pages.length} pages (has_more=${response.has_more})`,
    )

    return {
      records: pages.map((p: NotionPage) => transformPage({ page: p, meta })),
      nextPageToken: response.next_cursor || null,
      nextSyncToken: null,
      hasMore: response.has_more === true,
    }
  },

  buildApiRequest(pageToken) {
    const data: Record<string, any> = { page_size: NOTION_QUERY_PAGE_SIZE }
    if (pageToken) data.start_cursor = pageToken
    return { endpoint: '/v1/databases/{id}/query', params: data }
  },
}

/**
 * Wrap each Notion page in the legacy Nango sync template envelope:
 *   { id, row: <properties>, meta: { databaseId, title, path, last_modified } }
 *
 * Why: the existing dbt model `notion_pages_base.sql` reads
 *   JSON_EXTRACT_SCALAR(record, '$.id')
 *   JSON_EXTRACT_SCALAR(record, '$.meta.databaseId')
 *   TO_JSON_STRING(JSON_EXTRACT(record, '$.row'))
 *   JSON_EXTRACT_SCALAR(record, '$.meta.last_modified')
 * Producing the same shape from this handler keeps every downstream model
 * (notion_tasks, notion_contacts, ...) working without touching the SQL,
 * apart from renaming the source column from `record`/`synced_at` to
 * `_raw_record`/`_ingested_at` (handled separately in the dbt source/yml +
 * `notion_pages_base.sql`).
 */
export function transformPage({
  page,
  meta,
}: {
  page: NotionPage
  meta: NotionDatabasesStreamMetadata
}): Record<string, any> {
  return {
    id: page.id,
    object: page.object,
    archived: page.archived ?? false,
    // `in_trash` (trash) and `is_archived` (the separate "archive outdated
    // pages" feature) are only ever observed as `true` via the reconcile
    // handler — the query endpoint that feeds the normal sync excludes such
    // pages, so here they're effectively always false. Captured anyway so
    // both code paths write the same envelope shape.
    in_trash: page.in_trash ?? false,
    is_archived: page.is_archived ?? false,
    url: page.url ?? null,
    created_time: page.created_time ?? null,
    last_edited_time: page.last_edited_time ?? null,
    parent: page.parent ?? null,
    icon: page.icon ?? null,
    cover: page.cover ?? null,
    row: page.properties ?? {},
    meta: {
      databaseId: meta.databaseId,
      title: meta.databaseTitle,
      path: meta.databasePath,
      last_modified: page.last_edited_time ?? null,
    },
  }
}
