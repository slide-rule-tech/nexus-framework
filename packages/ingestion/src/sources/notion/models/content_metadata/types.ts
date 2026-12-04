// Notion search-result shapes for ContentMetadata. Each result is either a
// page or a database with top-level metadata only (no row content).

export interface NotionSearchResult {
  object: 'page' | 'database'
  id: string
  created_time?: string
  last_edited_time?: string
  archived?: boolean
  url?: string
  parent?: {
    type?: string
    database_id?: string
    page_id?: string
    workspace?: boolean
  }
  properties?: Record<string, any>
  title?: any
  icon?: any
  cover?: any
}

export interface NotionSearchResponse {
  object: 'list'
  results: NotionSearchResult[]
  next_cursor: string | null
  has_more: boolean
  type?: 'page_or_database'
}
