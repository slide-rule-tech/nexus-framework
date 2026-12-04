
// Shared-drive catalog + membership.
//
// Shared drives have no per-file owner, and their files come back from
// files.list WITHOUT inline `permissions[]`. Access to those files is therefore
// governed by drive MEMBERSHIP, which this model captures once per drive
// (rather than one permissions.list call per file). dbt expands drive members
// across that drive's files to resolve per-file access.
//
// Small and bounded (a domain has tens of shared drives at most), so this is
// non-streamable: one pass, all drives, each with its member list.
//
// Known gap (v1): per-file permission OVERRIDES inside a shared drive are not
// captured — drive-level membership covers the common case.

import { ModelHandler, SyncConfig } from '../../../types'
import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'
import {
  DRIVE_READONLY_SCOPE,
  listAllSharedDrives,
  resolveAdminEmail,
} from '../../utils/driveApi'

const PERMISSION_FIELDS =
  'nextPageToken,permissions(id,type,role,emailAddress,domain,displayName,deleted,expirationTime)'

export const workspaceDrivesHandler: ModelHandler = {
  tableName: 'google_drive_drives',

  async fetchRecords({
    syncConfig,
    limit,
  }: {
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
  }> {
    const adminEmail = resolveAdminEmail(syncConfig)
    const drives = await listAllSharedDrives({ syncConfig, adminEmail })

    if (drives.length === 0) {
      console.log('📁 No shared drives in this domain')
      return {
        records: [],
        nextPageToken: null,
        nextSyncToken: null,
        hasMore: false,
      }
    }

    const accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: adminEmail,
      scopes: [DRIVE_READONLY_SCOPE],
    })
    const connectionId =
      syncConfig.source.nangoConnection?.nangoProviderConnectionId ?? ''
    const providerConfigKey =
      syncConfig.source.nangoConnection?.providerConfigKey ?? ''
    const fetchedAt = new Date().toISOString()

    const records: any[] = []
    let failedDrives = 0
    for (const drive of drives) {
      const members: any[] = []
      let pageToken: string | null = null
      let membersError: string | null = null
      try {
        do {
          const response: any = await makeDirectApiRequestWithRetries({
            connectionId,
            providerConfigKey,
            // fileId is a PATH segment on Drive v3 — passing it as a query
            // param returns 404, which used to be swallowed below and land
            // every drive memberless.
            endpoint: `/drive/v3/files/${encodeURIComponent(drive.id)}/permissions`,
            params: {
              useDomainAdminAccess: true,
              supportsAllDrives: true,
              pageSize: Math.min(limit || 100, 100),
              fields: PERMISSION_FIELDS,
              ...(pageToken ? { pageToken } : {}),
            },
            accessToken,
            baseUrl: 'https://www.googleapis.com',
            maxRetries: 5,
          })
          if (response.permissions) members.push(...response.permissions)
          pageToken = response.nextPageToken || null
        } while (pageToken)
      } catch (error: any) {
        // One unreadable drive shouldn't sink the model — land it memberless,
        // but record WHY on the row. An empty members[] is indistinguishable
        // from a drive that genuinely has none, so without this a systematic
        // failure just looks like "no members" in the warehouse.
        membersError = String(error?.message ?? error).slice(0, 300)
        failedDrives++
        console.warn(
          `⚠️ Could not read members of drive ${drive.id}: ${membersError}`,
        )
      }

      records.push({
        ...drive,
        members,
        members_error: membersError,
        _updated_at: fetchedAt,
      })
    }

    if (failedDrives === records.length && records.length > 0) {
      // Every drive failing is a config/permission problem, not bad luck.
      console.error(
        `❌ Membership fetch failed for ALL ${failedDrives} shared drives — check the service account's drive scope and domain-admin rights.`,
      )
    }

    console.log(`📁 ${records.length} shared drives with membership`)
    return {
      records,
      nextPageToken: null,
      nextSyncToken: null,
      hasMore: false,
    }
  },

  buildApiRequest() {
    return {
      endpoint: '/drive/v3/drives',
      params: {
        useDomainAdminAccess: true,
        pageSize: 100,
        fields: 'nextPageToken,drives(id,name,createdTime,hidden,restrictions)',
      },
    }
  },
}
