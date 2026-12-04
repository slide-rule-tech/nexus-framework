// Notion page returned from /v1/databases/{id}/query, plus the per-stream
// metadata we keep on streamSyncs so the dbt notion_pages_base model can
// scope rows to a specific database.

import type { NotionSearchResult } from '../content_metadata/types'

export interface NotionDatabaseQueryResponse {
  object: 'list'
  results: NotionPage[]
  next_cursor: string | null
  has_more: boolean
}

export interface NotionPage {
  object: 'page'
  id: string
  created_time?: string
  last_edited_time?: string
  // `archived` is the deprecated alias for `in_trash` (always equal to it).
  // `in_trash` is the trash/delete flag. `is_archived` is the *separate*
  // "archive outdated pages" feature (Notion, 2026-03) — a page can be
  // is_archived=true while in_trash=false. All three are surfaced by
  // GET /v1/pages/{id}; archived/trashed pages are excluded from the
  // database query endpoint, so the reconcile handler is the only path
  // that observes is_archived / in_trash flipping to true.
  archived?: boolean
  in_trash?: boolean
  is_archived?: boolean
  url?: string
  parent?: { type?: string; database_id?: string; page_id?: string }
  properties: Record<string, any>
  icon?: any
  cover?: any
}

export interface NotionDatabasesStreamMetadata {
  databaseId: string
  databaseTitle: string | null
  databasePath: string | null
}

export type { NotionSearchResult }
