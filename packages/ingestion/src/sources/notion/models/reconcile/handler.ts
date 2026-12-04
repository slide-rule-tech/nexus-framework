
// Reconciliation model for Notion databases — detects pages that were
// archived, trashed, or hard-deleted since they were last synced.
//
// Why this exists: Notion's `POST /v1/databases/{id}/query` endpoint (which
// feeds the normal `NotionDatabases` incremental sync) silently EXCLUDES any
// page that is in_trash OR is_archived (the 2026-03 "archive outdated pages"
// feature). So when a page is archived/trashed it just vanishes from the
// query results — its stored row freezes at `is_archived:false`, and no
// amount of incremental (or even forceFullRefresh) re-querying ever observes
// the transition. The only endpoint that returns such pages is
// `GET /v1/pages/{id}`.
//
// Strategy (a "dependency model", same shape as WorkspaceGmailMessageBodies):
//   1. Read the set of page IDs we currently BELIEVE are live for this
//      database out of the `databases` landing table (latest row per page,
//      not already flagged archived/trashed/deleted).
//   2. Full-query Notion for the IDs that are actually live now.
//   3. gone = believed-live − actually-live  (newly archived/trashed/deleted)
//   4. GET /v1/pages/{id} for each gone page, classify, and emit a record
//      back into the SAME `databases` table. `notion_pages_base` keeps the
//      latest row per page by `synced_at`, so the fresh reconciled row wins
//      and the flag surfaces downstream with no extra dbt plumbing.
//
// Bounded cost: the per-page GETs only cover the gone set (normally a
// handful). Once a page is reconciled, its latest landing row is flagged, so
// step 1 stops returning it — it is never re-GET'd on subsequent runs.

import type { HandlerContext } from '../../../../types'
import { ModelHandler, SyncConfig } from '../../../types'
import { processInBatches } from '../../../../utils/batchRequests'
import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'
import { discoverNotionDatabases, transformPage } from '../databases/handler'
import { NotionDatabasesStreamMetadata, NotionPage } from '../databases/types'

const NOTION_QUERY_PAGE_SIZE = 100

function getNangoCreds({ syncConfig }: { syncConfig: SyncConfig }) {
  const secretKey = process.env.NANGO_SECRET_KEY
  const conn = syncConfig.source.nangoConnection
  if (
    !conn?.nangoProviderConnectionId ||
    !conn.providerConfigKey ||
    !secretKey
  ) {
    throw new Error(
      'Notion reconcile handler requires nangoProviderConnectionId, providerConfigKey, and NANGO_SECRET_KEY',
    )
  }
  return {
    connectionId: conn.nangoProviderConnectionId,
    providerConfigKey: conn.providerConfigKey,
    secretKey,
  }
}

/**
 * Page IDs (dashed UUIDs, as Notion's API expects) we currently believe are
 * live for this database: the latest landing row per page, excluding any
 * already flagged archived / trashed / deleted by a prior reconcile pass.
 */
async function loadBelievedLivePageIds({
  ctx,
  syncConfig,
  databaseId,
}: {
  ctx: HandlerContext | undefined
  syncConfig: SyncConfig
  databaseId: string
}): Promise<string[]> {
  if (!ctx) {
    throw new Error(
      'Notion reconcile handler requires warehouse access (ctx.warehouse)',
    )
  }
  const namespace = syncConfig.connection.namespace
  if (!namespace || !/^[a-z_][a-z0-9_]*$/.test(namespace)) {
    throw new Error('Notion reconcile handler requires connection.namespace')
  }
  // The landing table is not a nexus_* table, so qualify it explicitly with
  // the pipeline's schema. `_raw_record->>'id'` and `meta.databaseId` are the
  // dashed UUIDs written by transformPage.
  //
  // Postgres port of the monorepo's BigQuery statement (JSON_EXTRACT_SCALAR →
  // `->>`). Paged, because one warehouse call returns at most 8,192 rows.
  const table = `${namespace}.databases`
  const PAGE = 5000
  const ids: string[] = []
  for (let offset = 0; ; offset += PAGE) {
    const result = await ctx.warehouse.executeQuery({
      query: `
        with ranked as (
          select
            _raw_record->>'id' as page_id,
            _raw_record->>'is_archived' as is_archived,
            _raw_record->>'in_trash' as in_trash,
            _raw_record->>'__deleted' as deleted,
            row_number() over (
              partition by _raw_record->>'id'
              order by _ingested_at desc
            ) as rn
          from ${table}
          where _raw_record->'meta'->>'databaseId' = @databaseId
        )
        select page_id
        from ranked
        where rn = 1
          and page_id is not null
          and coalesce(is_archived, 'false') <> 'true'
          and coalesce(in_trash, 'false') <> 'true'
          and coalesce(deleted, 'false') <> 'true'
        order by page_id collate "C"
        limit ${PAGE} offset ${offset}
      `,
      parameters: { databaseId },
    })
    const rows = result.data as any[]
    for (const row of rows) {
      if (typeof row.page_id === 'string' && row.page_id.length > 0) {
        ids.push(row.page_id)
      }
    }
    if (rows.length < PAGE) break
  }
  return ids
}

/** All page IDs Notion currently returns for this database (i.e. live). */
async function loadLivePageIds({
  syncConfig,
  databaseId,
}: {
  syncConfig: SyncConfig
  databaseId: string
}): Promise<Set<string>> {
  const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
    syncConfig,
  })
  const live = new Set<string>()
  let cursor: string | null = null
  for (let pageNum = 0; pageNum < 1000; pageNum++) {
    const data: Record<string, any> = { page_size: NOTION_QUERY_PAGE_SIZE }
    if (cursor) data.start_cursor = cursor
    const resp = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: `/v1/databases/${databaseId}/query`,
      method: 'POST',
      data,
      secretKey,
    })) as {
      results: NotionPage[]
      next_cursor: string | null
      has_more: boolean
    }
    for (const p of resp.results || []) {
      if (p?.id) live.add(p.id)
    }
    if (!resp.has_more || !resp.next_cursor) break
    cursor = resp.next_cursor
  }
  return live
}

/**
 * GET a single gone page and build a `databases`-shaped record reflecting its
 * current lifecycle state.
 *   - archived (is_archived) / trashed (in_trash): full page is returned, so
 *     reuse transformPage to keep the exact envelope shape.
 *   - 404 object_not_found: hard-deleted / inaccessible — emit a minimal
 *     tombstone with __deleted:true (no properties to capture).
 * Returns null on a transient/unexpected error so the page is retried next run
 * (it stays in the believed-live set because we never wrote a flag for it).
 */
async function classifyGonePage({
  syncConfig,
  pageId,
  meta,
}: {
  syncConfig: SyncConfig
  pageId: string
  meta: NotionDatabasesStreamMetadata
}): Promise<Record<string, any> | null> {
  const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
    syncConfig,
  })
  try {
    const page = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: `/v1/pages/${pageId}`,
      method: 'GET',
      secretKey,
    })) as NotionPage
    if (page?.object === 'page') {
      return transformPage({ page, meta })
    }
    return null
  } catch (error: any) {
    const message: string = error?.message || ''
    if (message.includes('object_not_found') || message.includes('404')) {
      // Hard-deleted or no longer accessible. Tombstone it.
      return {
        id: pageId,
        object: 'page',
        archived: true,
        in_trash: true,
        is_archived: false,
        __deleted: true,
        row: {},
        meta: {
          databaseId: meta.databaseId,
          title: meta.databaseTitle,
          path: meta.databasePath,
          last_modified: null,
        },
      }
    }
    console.error(
      `⚠️ Notion reconcile: GET page ${pageId} failed: ${message.slice(0, 200)}`,
    )
    return null
  }
}

export const notionDatabasesReconcileHandler: ModelHandler = {
  // Write reconciled rows back into the same landing table the normal sync
  // uses, so `notion_pages_base`'s latest-row-per-page dedup surfaces them.
  tableName: 'databases',

  discoverStreams: discoverNotionDatabases,

  async fetchRecords({ ctx, syncConfig, stream }) {
    const meta = stream.metadata as NotionDatabasesStreamMetadata | undefined
    if (!meta?.databaseId) {
      throw new Error(
        `Notion reconcile.fetchRecords missing stream.metadata.databaseId for stream ${stream.identifier}`,
      )
    }

    let believedLive: string[]
    let live: Set<string>
    try {
      ;[believedLive, live] = await Promise.all([
        loadBelievedLivePageIds({
          ctx,
          syncConfig,
          databaseId: meta.databaseId,
        }),
        loadLivePageIds({ syncConfig, databaseId: meta.databaseId }),
      ])
    } catch (err: any) {
      const msg: string = err?.message ?? ''
      // Transient network failure — Nango already retried 3x. Skip this stream
      // (return empty, no records written) so one flaky database doesn't fail the
      // whole model sync. It will be reconciled on the next scheduled run.
      // HTTP errors (status= in message) still propagate so auth/config problems surface.
      if (
        msg.includes('Nango proxy request failed') &&
        !msg.includes('status=')
      ) {
        console.warn(
          `⚠️ Notion reconcile db ${meta.databaseId} (${meta.databaseTitle ?? 'untitled'}): transient Nango error — skipping run: ${msg.slice(0, 200)}`,
        )
        return {
          records: [],
          nextPageToken: null,
          nextSyncToken: null,
          hasMore: false,
        }
      }
      throw err
    }

    const gone = believedLive.filter((id) => !live.has(id))
    console.log(
      `📓 Notion reconcile db ${meta.databaseId} (${meta.databaseTitle ?? 'untitled'}): ` +
        `${believedLive.length} believed-live, ${live.size} live now, ${gone.length} gone`,
    )

    if (gone.length === 0) {
      return {
        records: [],
        nextPageToken: null,
        nextSyncToken: null,
        hasMore: false,
      }
    }

    const records = (
      await processInBatches({
        items: gone,
        processor: (pageId: string) =>
          classifyGonePage({ syncConfig, pageId, meta }),
        concurrency: 5,
        batchDelayMs: 0,
      })
    ).filter((r): r is Record<string, any> => r !== null)

    const archived = records.filter((r) => r.is_archived && !r.__deleted).length
    const trashed = records.filter(
      (r) => r.in_trash && !r.is_archived && !r.__deleted,
    ).length
    const deleted = records.filter((r) => r.__deleted).length
    console.log(
      `📓 Notion reconcile db ${meta.databaseId}: emitting ${records.length} ` +
        `(archived=${archived}, trashed=${trashed}, deleted=${deleted})`,
    )

    // Everything is handled in this single call; no pagination needed.
    return { records, nextPageToken: null, nextSyncToken: null, hasMore: false }
  },

  buildApiRequest() {
    return { endpoint: '/v1/pages/{id}', params: {} }
  },
}
