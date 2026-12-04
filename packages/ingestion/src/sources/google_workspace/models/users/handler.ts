
// Google Workspace Users model handler

import { ModelHandler, SyncConfig } from '../../../types'
import { WorkspaceUser } from './types'
import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequest } from '../../../../nango/nangoAuth'

/**
 * Google Workspace Users model handler
 * Implements the ModelHandler interface for Google Workspace Users
 */
export const workspaceUsersHandler: ModelHandler = {
  tableName: 'google_workspace_users',

  /**
   * Fetch users from Google Admin Directory API
   * Users are not streamable - we fetch all users in one go
   * Note: Admin Directory API doesn't support incremental sync (no syncToken)
   */
  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: {
      identifier: string
    }
    pageToken: string | null
    syncToken?: string | null
    limit: number
  }): Promise<{
    records: WorkspaceUser[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
  }> {
    console.log(
      `👥 Fetching Google Workspace users with pageToken: ${pageToken || 'none'}`,
    )

    // Get admin email from config (required for domain-wide delegation)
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

    // Generate access token for admin user using domain-wide delegation
    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: adminEmail,
      scopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly'],
    })

    // Build API request
    const apiRequest = this.buildApiRequest(pageToken, null, { domain })

    // Make direct API request (not via Nango proxy)
    const response = await makeDirectApiRequest({
      endpoint: apiRequest.endpoint,
      params: {
        ...apiRequest.params,
        maxResults: Math.min(limit, 500), // Google Admin API max is 500
      },
      accessToken,
      baseUrl: 'https://admin.googleapis.com',
    })

    console.log(
      `✅ Fetched ${response.users?.length || 0} users from Google Admin Directory`,
    )

    // Transform records to include cursor fields
    const records = (response.users || []).map((user: any) => ({
      id: user.id,
      primaryEmail: user.primaryEmail,
      name: user.name
        ? {
            givenName: user.name.givenName || '',
            familyName: user.name.familyName || '',
            fullName: user.name.fullName || '',
          }
        : undefined,
      suspended: user.suspended || false,
      orgUnitPath: user.orgUnitPath || '/',
      isAdmin: user.isAdmin || false,
      isDelegatedAdmin: user.isDelegatedAdmin || false,
      lastLoginTime: user.lastLoginTime,
      creationTime: user.creationTime,
      customerId: user.customerId,
      kind: user.kind,
      etag: user.etag,
      _updated_at: new Date().toISOString(),
      _sync_timestamp: user.lastLoginTime
        ? new Date(user.lastLoginTime).toISOString()
        : null,
    }))

    return {
      records,
      nextPageToken: response.nextPageToken || null,
      nextSyncToken: null, // Admin Directory API doesn't support incremental sync
      hasMore: !!response.nextPageToken,
    }
  },

  /**
   * Build API request configuration
   */
  buildApiRequest(
    pageToken: string | null,
    syncToken: string | null,
    sourceConfig?: { domain?: string },
  ): {
    endpoint: string
    params: Record<string, any>
  } {
    const params: Record<string, any> = {
      maxResults: 500,
      projection: 'full',
      orderBy: 'email',
    }

    // Add domain if provided (required for Google Admin Directory API)
    if (sourceConfig?.domain) {
      params.domain = sourceConfig.domain
    }

    // Add pageToken if provided (pagination)
    if (pageToken) {
      params.pageToken = pageToken
    }

    return {
      endpoint: '/admin/directory/v1/users',
      params,
    }
  },
}
