
import { SourceConfig } from '../types'
import { notionContentMetadataHandler } from './models/content_metadata/handler'
import { notionDatabasesHandler } from './models/databases/handler'
import { notionDatabasesReconcileHandler } from './models/reconcile/handler'
import { notionUsersHandler } from './models/users/handler'

/**
 * Notion source configuration. Three models:
 *
 *   - NotionUsers           — workspace members (small, bounded; full re-pull every sync)
 *   - NotionContentMetadata — page/database top-level metadata via /v1/search
 *                             (incremental: sort by last_edited_time desc + short-circuit)
 *   - NotionDatabases       — page rows per database, one stream per database
 *                             (incremental: server-side last_edited_time filter)
 *
 * Notion has no workspace-level sync token, so incremental is timestamp-based
 * via the per-page `last_edited_time` field (handler-driven). The standard
 * `lastSyncTimestamp` from the stream workflow is the cutoff.
 *
 *   - NotionDatabasesReconcile — detects pages archived / trashed / hard-deleted
 *                             since last seen and writes their current state
 *                             back into the `databases` table. The query
 *                             endpoint feeding NotionDatabases EXCLUDES
 *                             archived/trashed pages (so forceFullRefresh can't
 *                             reconcile them either) — only GET /v1/pages/{id}
 *                             sees them, and that's what this model does for the
 *                             gone set. It reads the ACCUMULATED `databases`
 *                             landing table (every prior sync's rows). In this
 *                             port models run one after another in
 *                             `executionOrder`, so it also sees this run's
 *                             NotionDatabases rows.
 *
 * NotionPageBodies (page content as markdown) is NOT ported: this tenant's
 * pipeline does not sync it.
 *
 * `isFullRefreshOnly` is intentionally NOT set on these models. The previous
 * setting caused `filterModelsForSync` to skip every Notion model on every
 * cron after the first successful run, leaving the source perpetually stale.
 */
export const notionSourceConfig: SourceConfig = {
  sourceType: 'notion',
  models: [
    {
      modelType: 'NotionUsers',
      handler: notionUsersHandler,
      executionOrder: 1,
      isStreamable: false,
    },
    {
      modelType: 'NotionContentMetadata',
      handler: notionContentMetadataHandler,
      executionOrder: 2,
      isStreamable: false,
    },
    {
      modelType: 'NotionDatabases',
      handler: notionDatabasesHandler,
      executionOrder: 3,
      isStreamable: true,
    },
    {
      // Reads the `databases` landing table to learn which pages we last
      // believed live, then diffs against Notion's live set. executionOrder is
      // advisory only (the spawn loop ignores it) — this runs concurrently with
      // NotionDatabases, which is safe: it uses the accumulated landing table,
      // not this run's fresh writes.
      modelType: 'NotionDatabasesReconcile',
      handler: notionDatabasesReconcileHandler,
      executionOrder: 4,
      isStreamable: true,
    },
  ],
}
