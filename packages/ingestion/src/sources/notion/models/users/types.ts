// Notion Users API response shape — see https://developers.notion.com/reference/get-users

export interface NotionUser {
  object: 'user'
  id: string
  type?: 'person' | 'bot'
  name?: string | null
  avatar_url?: string | null
  person?: { email?: string }
  bot?: Record<string, unknown>
}

export interface NotionUsersListResponse {
  object: 'list'
  results: NotionUser[]
  next_cursor: string | null
  has_more: boolean
}
