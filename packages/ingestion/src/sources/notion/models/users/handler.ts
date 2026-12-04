
import { ModelHandler, SyncConfig } from '../../../types'
import { NotionUser, NotionUsersListResponse } from './types'

import { makeNangoProxyRequest } from '../../../../nango/nangoAuth'

const NOTION_USERS_PAGE_SIZE = 100

function getNangoCreds({ syncConfig }: { syncConfig: SyncConfig }) {
  const secretKey = process.env.NANGO_SECRET_KEY
  const conn = syncConfig.source.nangoConnection
  if (
    !conn?.nangoProviderConnectionId ||
    !conn.providerConfigKey ||
    !secretKey
  ) {
    throw new Error(
      'Notion users handler requires nangoProviderConnectionId, providerConfigKey, and NANGO_SECRET_KEY',
    )
  }
  return {
    connectionId: conn.nangoProviderConnectionId,
    providerConfigKey: conn.providerConfigKey,
    secretKey,
  }
}

export const notionUsersHandler: ModelHandler = {
  tableName: 'users',

  async fetchRecords({ syncConfig, pageToken, limit }) {
    const { connectionId, providerConfigKey, secretKey } = getNangoCreds({
      syncConfig,
    })

    const params: Record<string, any> = {
      page_size: Math.min(
        limit || NOTION_USERS_PAGE_SIZE,
        NOTION_USERS_PAGE_SIZE,
      ),
    }
    if (pageToken) {
      params.start_cursor = pageToken
    }

    const response = (await makeNangoProxyRequest({
      connectionId,
      providerConfigKey,
      endpoint: '/v1/users',
      params,
      secretKey,
    })) as NotionUsersListResponse

    const users = response.results || []
    console.log(
      `📓 Notion users: fetched ${users.length} users (has_more=${response.has_more})`,
    )

    return {
      records: users.map((u: NotionUser) => transformUser({ user: u })),
      nextPageToken: response.next_cursor || null,
      nextSyncToken: null, // Notion has no workspace-level sync token
      hasMore: response.has_more === true,
    }
  },

  buildApiRequest(pageToken) {
    const params: Record<string, any> = { page_size: NOTION_USERS_PAGE_SIZE }
    if (pageToken) params.start_cursor = pageToken
    return { endpoint: '/v1/users', params }
  },
}

// Wrap each user in the legacy Nango Notion sync template envelope
// ({ id, ...user }) so existing dbt models like
// clients/{client}/models/sources/notion/normalized/notion_users.sql keep
// parsing it without changes.
function transformUser({ user }: { user: NotionUser }): Record<string, any> {
  return {
    id: user.id,
    object: user.object,
    type: user.type,
    name: user.name ?? null,
    avatar_url: user.avatar_url ?? null,
    person: user.person ?? null,
    bot: user.bot ?? null,
  }
}
