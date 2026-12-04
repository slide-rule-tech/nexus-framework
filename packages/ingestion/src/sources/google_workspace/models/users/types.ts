// TypeScript types for Google Workspace Users

export interface WorkspaceUserName {
  givenName?: string
  familyName?: string
  fullName?: string
}

export interface WorkspaceUser {
  id: string
  primaryEmail: string
  name?: WorkspaceUserName
  suspended: boolean
  orgUnitPath?: string
  isAdmin?: boolean
  isDelegatedAdmin?: boolean
  lastLoginTime?: string
  creationTime?: string
  customerId?: string
  kind?: string
  etag?: string
  _updated_at?: string
  _sync_timestamp?: string | null
}
