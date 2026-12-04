
// Shared helpers for the Drive metadata models (drive_files / drive_drives).
//
// Both models need the same two lookups: the domain's active users (one Drive
// listing stream each) and the domain's shared drives (which have no owner, so
// their files are listed per-drive with admin impersonation). Kept here rather
// than duplicated per handler — the Directory paging block mirrors the one in
// models/gmail_messages/handler.ts:discoverStreams.

import { generateAccessTokenForUser } from './auth'
import { makeDirectApiRequest } from '../../../nango/nangoAuth'
import type { SyncConfig } from '../../types'

export const DRIVE_READONLY_SCOPE =
  'https://www.googleapis.com/auth/drive.readonly'
export const DIRECTORY_USERS_SCOPE =
  'https://www.googleapis.com/auth/admin.directory.user.readonly'

/** Admin mailbox used for Directory + domain-admin Drive calls. */
export function resolveAdminEmail(syncConfig: SyncConfig): string {
  const adminEmail =
    syncConfig.source.config?.adminEmail
  if (!adminEmail) {
    throw new Error('adminEmail is required in syncConfig.source.config')
  }
  return adminEmail
}

/** Domain part of the admin email — what Directory queries are scoped to. */
export function resolveDomain(adminEmail: string): string {
  const domain = adminEmail.split('@')[1]
  if (!domain) {
    throw new Error(`Invalid admin email format: ${adminEmail}`)
  }
  return domain
}

/**
 * ALL users in the workspace domain (paged Directory list), suspended
 * included. Former employees' suspended accounts still own client folders
 * (e.g. an ex-advisor's My Drive client folders); filtering them out made
 * those folders invisible to ingestion. Callers must tolerate impersonation
 * failing for individual suspended accounts.
 */
export async function listWorkspaceUsers({
  syncConfig,
  adminEmail,
}: {
  syncConfig: SyncConfig
  adminEmail: string
}): Promise<string[]> {
  const domain = resolveDomain(adminEmail)
  const accessToken = await generateAccessTokenForUser({
    syncConfig,
    userEmail: adminEmail,
    scopes: [DIRECTORY_USERS_SCOPE],
  })

  const users: Array<{ primaryEmail: string; suspended?: boolean }> = []
  let pageToken: string | null = null
  do {
    const response: any = await makeDirectApiRequest({
      endpoint: '/admin/directory/v1/users',
      params: {
        domain,
        maxResults: 500,
        projection: 'full',
        orderBy: 'email',
        ...(pageToken ? { pageToken } : {}),
      },
      accessToken,
      baseUrl: 'https://admin.googleapis.com',
    })
    if (response.users) users.push(...response.users)
    pageToken = response.nextPageToken || null
  } while (pageToken)

  return users.map((u) => u.primaryEmail)
}

export interface SharedDrive {
  id: string
  name?: string
  createdTime?: string
  hidden?: boolean
  restrictions?: Record<string, unknown>
}

export interface DrivePermission {
  id?: string
  type?: string
  role?: string
  emailAddress?: string
  domain?: string
  displayName?: string
  deleted?: boolean
  expirationTime?: string
}

const DRIVE_MEMBER_FIELDS =
  'nextPageToken,permissions(id,type,role,emailAddress,domain,displayName,deleted,expirationTime)'

/**
 * A shared drive's membership, via domain-admin access.
 *
 * NOTE the endpoint shape: fileId is a PATH segment on Drive v3. Passing it as
 * a query param (`/drive/v3/permissions?fileId=…`) returns 404, which silently
 * produced memberless drives until it was caught against real data.
 */
export async function fetchDriveMembers({
  driveId,
  accessToken,
}: {
  driveId: string
  accessToken: string
}): Promise<DrivePermission[]> {
  const members: DrivePermission[] = []
  let pageToken: string | null = null
  do {
    const response: any = await makeDirectApiRequest({
      endpoint: `/drive/v3/files/${encodeURIComponent(driveId)}/permissions`,
      params: {
        useDomainAdminAccess: true,
        supportsAllDrives: true,
        pageSize: 100,
        fields: DRIVE_MEMBER_FIELDS,
        ...(pageToken ? { pageToken } : {}),
      },
      accessToken,
      baseUrl: 'https://www.googleapis.com',
    })
    if (response.permissions) members.push(...response.permissions)
    pageToken = response.nextPageToken || null
  } while (pageToken)
  return members
}

/**
 * Who to impersonate when listing a shared drive's files.
 *
 * `drives.list` accepts useDomainAdminAccess and so returns EVERY drive in the
 * domain — but `files.list?corpora=drive` has no such escape hatch and 403s
 * (teamDriveMembershipRequired) unless the acting user is a member. The admin
 * isn't in every drive, so pick an actual member instead. Groups can't be
 * impersonated, so only individual users qualify; strongest role first, since
 * an organizer is least likely to lose access.
 */
export function pickImpersonationTarget(
  members: DrivePermission[],
  fallbackEmail: string,
): string {
  const roleRank: Record<string, number> = {
    organizer: 0,
    fileOrganizer: 1,
    writer: 2,
    commenter: 3,
    reader: 4,
  }
  const candidates = members
    .filter(
      (m) =>
        m.type === 'user' &&
        !m.deleted &&
        !!m.emailAddress &&
        // Service accounts can't be impersonated via DWD.
        !m.emailAddress.endsWith('.iam.gserviceaccount.com'),
    )
    .sort(
      (a, b) => (roleRank[a.role ?? ''] ?? 99) - (roleRank[b.role ?? ''] ?? 99),
    )
  return candidates[0]?.emailAddress ?? fallbackEmail
}

/**
 * Every shared drive in the domain, via domain-admin access. Shared drives are
 * few (tens at most), so this pages to exhaustion rather than streaming.
 *
 * Returns [] (with a warning) when the admin can't enumerate drives — a domain
 * with no shared drives, or an admin lacking the privilege, shouldn't fail the
 * whole sync; My Drive listing still works.
 */
export async function listAllSharedDrives({
  syncConfig,
  adminEmail,
}: {
  syncConfig: SyncConfig
  adminEmail: string
}): Promise<SharedDrive[]> {
  let accessToken: string
  try {
    accessToken = await generateAccessTokenForUser({
      syncConfig,
      userEmail: adminEmail,
      scopes: [DRIVE_READONLY_SCOPE],
    })
  } catch (error: any) {
    console.warn(
      `⚠️ Could not mint a Drive token for ${adminEmail}: ${error?.message}`,
    )
    return []
  }

  const drives: SharedDrive[] = []
  let pageToken: string | null = null
  try {
    do {
      const response: any = await makeDirectApiRequest({
        endpoint: '/drive/v3/drives',
        params: {
          useDomainAdminAccess: true,
          pageSize: 100,
          fields:
            'nextPageToken,drives(id,name,createdTime,hidden,restrictions)',
          ...(pageToken ? { pageToken } : {}),
        },
        accessToken,
        baseUrl: 'https://www.googleapis.com',
      })
      if (response.drives) drives.push(...response.drives)
      pageToken = response.nextPageToken || null
    } while (pageToken)
  } catch (error: any) {
    console.warn(
      `⚠️ Shared-drive enumeration failed (continuing with My Drive only): ${error?.message}`,
    )
    return []
  }

  return drives
}
