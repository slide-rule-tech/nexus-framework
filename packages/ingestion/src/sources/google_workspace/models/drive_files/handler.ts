
// Google Drive FILE METADATA model (no file contents — that's a future
// dependency-timed enricher, mirroring gmail_message_bodies).
//
// Fan-out: the naive "list everything each user can see" duplicates every
// shared file once per user with access (10-50x at a 26-person org). Instead we
// list by OWNERSHIP:
//   - one stream per user, listing `'me' in owners`  → each My Drive file once,
//     and (as owner) with its `permissions[]` inline, so "who has access"
//     — including external guests — comes free on the same call;
//   - one stream per shared drive (shared drives have no owner), listed with
//     admin impersonation. Shared-drive files carry no inline permissions;
//     drive membership is captured by the WorkspaceDrives model instead;
//   - plus a second pass per user for `sharedWithMe` files, which catches
//     externally-OWNED docs shared into the domain. These can legitimately
//     duplicate (one doc shared to several staff) — dbt dedups by file id with
//     owned/drive rows winning over shared-with-me rows.
//
// Incrementality: the Drive CHANGES API, with a periodic full re-list to
// reconcile. This model used to re-list every file every night, which at AWM
// meant ~217k files listed to discover ~19k that had actually changed.
//
// Why changes.list and not a `modifiedTime` cursor: PERMISSION CHANGES DO NOT
// BUMP `modifiedTime`. A timestamp cursor would silently miss every sharing
// change — the very thing this model exists to track. The changes feed reports
// created, modified, trashed, deleted AND permission changes, so it is the only
// incremental cursor that preserves this source's purpose.
//
// Three things the old full re-list gave us for free, and how each is replaced:
//
//   1. DELETION. "Absent from the newest snapshot ⇒ gone" no longer holds, so
//      disappearance is now stated explicitly: a `removed`/`trashed` change
//      lands a TOMBSTONE record (see types.ts). dbt only honours a tombstone
//      from the same stream that produced the file's current metadata row —
//      one user losing access is not the file being deleted.
//   2. DRIFT. Anything the feed never told us about (a change lost to token
//      expiry, a stream that failed for a week) would otherwise be wrong
//      forever. So every stream still does a FULL re-list every
//      FULL_RELIST_INTERVAL_DAYS, which re-establishes the snapshot and lets
//      dbt tombstone whatever failed to reappear. Bounded staleness instead of
//      unbounded.
//   3. COMPLETENESS. A full re-list that dies halfway must not look like a
//      successful snapshot, or dbt would tombstone every file the run never
//      reached. So a completed full re-list ends with an explicit
//      `_relist_complete` marker record, and dbt takes its reconcile watermark
//      from markers only.
//
// The per-stream cursor rides the existing `syncToken` plumbing (see the Gmail
// historyId precedent in models/gmail_messages/handler.ts). It packs the Drive
// page token together with when this stream was last fully re-listed, because
// that is per-stream state and `syncToken` is the only per-stream slot we have.
// The workflow persists it only when every page of the stream succeeded, so a
// failed run leaves the previous cursor in place and simply replays.

import type { ModelHandler, SyncConfig } from '../../../types'
import type {
  DriveFileRecord,
  DriveRecord,
  DriveRelistMarkerRecord,
  DriveStreamKind,
  DriveTombstoneRecord,
} from './types'
import { generateAccessTokenForUser } from '../../utils/auth'
import { makeDirectApiRequestWithRetries } from '../../utils/directApiRequest'
import {
  DRIVE_READONLY_SCOPE,
  fetchDriveMembers,
  listWorkspaceUsers,
  listAllSharedDrives,
  pickImpersonationTarget,
  resolveAdminEmail,
} from '../../utils/driveApi'
import { generateAccessTokenForUser as mintToken } from '../../utils/auth'

/** Drive caps page size at 1000. */
const MAX_PAGE_SIZE = 1000

/**
 * How often each stream falls back to a full re-list to reconcile drift.
 * Overridable per source via `config.drive_full_relist_days`.
 *
 * This is the knob that trades scan volume against how long a missed deletion
 * can linger. Weekly keeps ~6 nights in 7 incremental while capping drift at a
 * week.
 */
const FULL_RELIST_INTERVAL_DAYS = 7

/**
 * How many consecutive EMPTY pages we'll skip past inside one fetchRecords
 * call. The page processor treats a zero-record page as end-of-stream (it drops
 * the handler's nextPageToken — see syncUtils.syncPage), so returning an empty
 * page mid-stream silently truncates the sync. That was survivable when every
 * night re-listed everything; now a truncated full re-list would advance
 * nothing (no marker) but a truncated CHANGES feed would strand changes behind
 * a token we never advanced. Skipping empty pages in-handler avoids the whole
 * class of problem.
 */
const MAX_EMPTY_PAGE_SKIPS = 25

/** Metadata we keep per file. Anything not listed here is dropped by the API. */
const FILE_FIELDS = [
  'id',
  'name',
  'mimeType',
  'parents',
  'driveId',
  'createdTime',
  'modifiedTime',
  'owners(emailAddress,displayName)',
  'lastModifyingUser(emailAddress)',
  'sharingUser(emailAddress)',
  'shared',
  'permissions(id,type,role,emailAddress,domain,displayName,deleted,expirationTime)',
  'size',
  'quotaBytesUsed',
  'webViewLink',
  'trashed',
  'shortcutDetails(targetId,targetMimeType)',
].join(',')

const LIST_FIELDS = `nextPageToken,files(${FILE_FIELDS})`

const CHANGES_FIELDS = `nextPageToken,newStartPageToken,changes(changeType,removed,fileId,time,file(${FILE_FIELDS}))`

const DRIVE_BASE_URL = 'https://www.googleapis.com'

// ---------------------------------------------------------------------------
// Cursor (syncToken)
// ---------------------------------------------------------------------------

/**
 * Version tag on the stored cursor. An unrecognised or unparseable cursor is
 * treated as "no cursor" — i.e. a full re-list — so a format change degrades
 * into a safe, self-healing extra crawl instead of an error.
 */
const CURSOR_VERSION = 'drive1'

export interface DriveCursor {
  /** Drive changes page token to resume the feed from. */
  startPageToken: string
  /** When this stream last COMPLETED a full re-list (epoch ms). */
  fullListedAt: number
}

export function encodeCursor(cursor: DriveCursor): string {
  return `${CURSOR_VERSION}|${cursor.startPageToken}|${cursor.fullListedAt}`
}

export function parseCursor(
  raw: string | null | undefined,
): DriveCursor | null {
  if (!raw) return null
  const parts = raw.split('|')
  if (parts.length !== 3 || parts[0] !== CURSOR_VERSION) return null
  const startPageToken = parts[1]
  const fullListedAt = Number(parts[2])
  if (!startPageToken || !Number.isFinite(fullListedAt)) return null
  return { startPageToken, fullListedAt }
}

function fullRelistIntervalMs(syncConfig: SyncConfig): number {
  const configured = Number(
    (syncConfig.source.config as any)?.drive_full_relist_days,
  )
  const days =
    Number.isFinite(configured) && configured > 0
      ? configured
      : FULL_RELIST_INTERVAL_DAYS
  return days * 24 * 60 * 60 * 1000
}

// ---------------------------------------------------------------------------
// Page tokens
// ---------------------------------------------------------------------------

/**
 * Which listing a page token belongs to. The mode is encoded IN the page token
 * rather than re-derived from the syncToken each page, because a stream can
 * switch modes mid-run: when an expired cursor forces a full re-list, pages 2..N
 * must stay on the full-list path even though the (stale) syncToken is still
 * being handed back to us. Same reason Gmail prefixes its recovery pages.
 */
type PageMode = 'own' | 'shared' | 'all' | 'changes'

const PAGE_MODE_PREFIX: Record<PageMode, string> = {
  own: 'own',
  shared: 'shared',
  all: 'all',
  changes: 'chg',
}

function encodePageToken(mode: PageMode, token: string | null): string {
  return `${PAGE_MODE_PREFIX[mode]}:${token ?? ''}`
}

function parsePageToken(pageToken: string | null): {
  mode: PageMode | null
  token: string | null
} {
  if (!pageToken) return { mode: null, token: null }
  const separator = pageToken.indexOf(':')
  if (separator === -1) {
    // A bare Drive token — only reachable from a run that started before this
    // handler shipped. Treat it as the owned pass, which is where it came from.
    return { mode: 'own', token: pageToken }
  }
  const prefix = pageToken.slice(0, separator)
  const token = pageToken.slice(separator + 1)
  const mode: PageMode | null =
    prefix === 'own'
      ? 'own'
      : prefix === 'shared'
        ? 'shared'
        : prefix === 'all'
          ? 'all'
          : prefix === 'chg'
            ? 'changes'
            : null
  return { mode, token: token.length > 0 ? token : null }
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

interface ApiContext {
  connectionId: string
  providerConfigKey: string
  accessToken: string
}

async function driveRequest(
  api: ApiContext,
  endpoint: string,
  params: Record<string, any>,
): Promise<any> {
  return makeDirectApiRequestWithRetries({
    connectionId: api.connectionId,
    providerConfigKey: api.providerConfigKey,
    endpoint,
    params,
    accessToken: api.accessToken,
    baseUrl: DRIVE_BASE_URL,
    maxRetries: 5,
  })
}

/**
 * The "start listening from here" token for a stream. Fetched BEFORE a full
 * re-list so that anything changing DURING the crawl is replayed on the next
 * incremental rather than falling into the gap between the two.
 */
async function fetchStartPageToken(
  api: ApiContext,
  driveId?: string | null,
): Promise<string> {
  const response = await driveRequest(api, '/drive/v3/changes/startPageToken', {
    supportsAllDrives: true,
    ...(driveId ? { driveId } : {}),
  })
  const token = response?.startPageToken
  if (!token) {
    throw new Error(
      `Drive changes.getStartPageToken returned no token${driveId ? ` for drive ${driveId}` : ''}`,
    )
  }
  return String(token)
}

/**
 * Does this error mean "your page token is no longer usable"?
 *
 * Drive expires change tokens (410 Gone / `pageTokenInvalid`), and rejects a
 * token it can't parse with a 400 `Invalid Value`. Either way the cursor can
 * never un-expire, so the only recovery is a full re-list that mints a fresh
 * token — otherwise the stream fails identically on every scheduled run
 * forever (the failure mode the Gmail handler's history-expiry path exists to
 * avoid).
 */
function isExpiredCursorError(error: any): boolean {
  const message = String(error?.message ?? error)
  if (message.includes('410')) return true
  if (
    message.includes('400') &&
    (message.includes('pageToken') ||
      message.includes('Invalid Value') ||
      message.includes('invalid'))
  ) {
    return true
  }
  return false
}

/**
 * A shared drive whose only members are groups can't be impersonated into.
 * Skip it rather than failing the whole model — one unreachable drive shouldn't
 * cost us the other 200k files.
 */
function isUnreachableDriveError(error: any): boolean {
  return String(error?.message ?? error).includes('teamDriveMembershipRequired')
}

/**
 * Streams include suspended users (their My Drives still own client folders),
 * and Google refuses some account states in TWO places: token minting
 * (invalid_grant: disabled/deleted) and — for accounts where the mint succeeds
 * anyway — the Drive call itself (401 "Active session is invalid. Error code:
 * 4", seen for suspended/never-logged-in accounts). Skip just that user rather
 * than failing the model, but only for these per-user account-state failures;
 * anything that could be a domain-wide misconfig (bad scopes, revoked
 * delegation) should still fail loudly. Shared-drive streams act as an admin,
 * so this never applies to them — an admin refusal IS a domain-wide problem.
 */
function isPerUserAuthRefusal(error: any): boolean {
  return /invalid_grant|active session is invalid|user is suspended|account (has been |is )?(disabled|deleted)|not found/i.test(
    String(error?.message ?? error),
  )
}

// ---------------------------------------------------------------------------
// Full re-list
// ---------------------------------------------------------------------------

interface PageResult {
  records: DriveRecord[]
  nextPageToken: string | null
  hasMore: boolean
}

/**
 * One page of a user's full re-list: the owned pass first, then shared-with-me,
 * handing over between them via the page-token mode. Skips past empty pages
 * in-handler (see MAX_EMPTY_PAGE_SKIPS).
 */
async function listUserFullPage({
  api,
  userEmail,
  startMode,
  startToken,
  pageSize,
}: {
  api: ApiContext
  userEmail: string
  startMode: 'own' | 'shared'
  startToken: string | null
  pageSize: number
}): Promise<PageResult> {
  let mode: 'own' | 'shared' = startMode
  let token = startToken
  const records: DriveFileRecord[] = []

  for (let attempt = 0; attempt < MAX_EMPTY_PAGE_SKIPS; attempt++) {
    const response = await driveRequest(api, '/drive/v3/files', {
      q:
        mode === 'own'
          ? "'me' in owners and trashed = false"
          : 'sharedWithMe = true and trashed = false',
      corpora: 'user',
      pageSize,
      fields: LIST_FIELDS,
      ...(token ? { pageToken: token } : {}),
    })

    const streamKind: DriveStreamKind =
      mode === 'own' ? 'user_owned' : 'user_shared_with_me'
    const page = toRecords(response.files, streamKind, userEmail)
    records.push(...page)

    const apiNextPage: string | null = response.nextPageToken || null
    logPage({
      label: `${userEmail} (${mode === 'own' ? 'owned' : 'shared-with-me'})`,
      records: page,
      pageToken: token,
      hasMore: Boolean(apiNextPage),
    })

    if (apiNextPage) {
      if (records.length > 0) {
        return {
          records,
          nextPageToken: encodePageToken(mode, apiNextPage),
          hasMore: true,
        }
      }
      token = apiNextPage
      continue
    }

    if (mode === 'own') {
      console.log(
        `📂 ${userEmail}: owned listing done, starting shared-with-me`,
      )
      if (records.length > 0) {
        return {
          records,
          nextPageToken: encodePageToken('shared', null),
          hasMore: true,
        }
      }
      mode = 'shared'
      token = null
      continue
    }

    // Both passes exhausted — the stream's snapshot is complete.
    console.log(`📂 ${userEmail}: shared-with-me listing done`)
    return {
      records: [...records, relistMarker('user_owned', userEmail)],
      nextPageToken: null,
      hasMore: false,
    }
  }

  // Deliberately fatal. Returning quietly here would look like a COMPLETED
  // re-list to the workflow — it would persist the cursor minted on page 1 and
  // switch the stream to incremental, with no completion marker ever landed.
  // dbt would then have a stream carrying incremental rows and no reconcile
  // watermark. Failing leaves the previous cursor in place and retries.
  throw new Error(
    `Drive full re-list for ${userEmail} hit ${MAX_EMPTY_PAGE_SKIPS} consecutive empty pages without finishing`,
  )
}

/** One page of a shared drive's full re-list. */
async function listDriveFullPage({
  api,
  driveId,
  driveLabel,
  startToken,
  pageSize,
}: {
  api: ApiContext
  driveId: string
  driveLabel: string
  startToken: string | null
  pageSize: number
}): Promise<PageResult> {
  let token = startToken
  const records: DriveFileRecord[] = []

  for (let attempt = 0; attempt < MAX_EMPTY_PAGE_SKIPS; attempt++) {
    const response = await driveRequest(api, '/drive/v3/files', {
      q: 'trashed = false',
      corpora: 'drive',
      driveId,
      includeItemsFromAllDrives: true,
      supportsAllDrives: true,
      pageSize,
      fields: LIST_FIELDS,
      ...(token ? { pageToken: token } : {}),
    })

    const page = toRecords(response.files, 'drive', driveId)
    records.push(...page)

    const apiNextPage: string | null = response.nextPageToken || null
    logPage({
      label: `shared drive ${driveLabel}`,
      records: page,
      pageToken: token,
      hasMore: Boolean(apiNextPage),
    })

    if (apiNextPage) {
      if (records.length > 0) {
        return {
          records,
          nextPageToken: encodePageToken('all', apiNextPage),
          hasMore: true,
        }
      }
      token = apiNextPage
      continue
    }

    return {
      records: [...records, relistMarker('drive', driveId)],
      nextPageToken: null,
      hasMore: false,
    }
  }

  // Fatal for the same reason as the user path above.
  throw new Error(
    `Drive full re-list for shared drive ${driveLabel} hit ${MAX_EMPTY_PAGE_SKIPS} consecutive empty pages without finishing`,
  )
}

// ---------------------------------------------------------------------------
// Incremental (changes feed)
// ---------------------------------------------------------------------------

interface ChangesPageResult extends PageResult {
  /** Present only on the final page — the cursor for the next run. */
  newStartPageToken: string | null
}

/**
 * One page of a stream's changes feed.
 *
 * `driveId` set → a shared drive's feed (needs the all-drives flags).
 * `driveId` null → a user's own corpora. We deliberately DON'T set
 * `includeItemsFromAllDrives` there: shared-drive files have their own stream,
 * and pulling them per-member would resurrect exactly the fan-out this model
 * was built to avoid.
 */
async function fetchChangesPage({
  api,
  startToken,
  pageSize,
  userEmail,
  driveId,
  label,
}: {
  api: ApiContext
  startToken: string
  pageSize: number
  userEmail: string | null
  driveId: string | null
  label: string
}): Promise<ChangesPageResult> {
  let token = startToken
  const records: DriveRecord[] = []

  for (let attempt = 0; attempt < MAX_EMPTY_PAGE_SKIPS; attempt++) {
    const response = await driveRequest(api, '/drive/v3/changes', {
      pageToken: token,
      pageSize,
      // Without this, a deletion is simply absent from the feed and we'd never
      // learn about it — the whole point of the tombstone path.
      includeRemoved: true,
      supportsAllDrives: true,
      fields: CHANGES_FIELDS,
      ...(driveId
        ? { driveId, includeItemsFromAllDrives: true }
        : { includeItemsFromAllDrives: false }),
    })

    const page = changesToRecords({
      changes: response.changes,
      userEmail,
      driveId,
    })
    records.push(...page)

    const apiNextPage: string | null = response.nextPageToken || null
    const newStartPageToken: string | null = response.newStartPageToken || null
    logChangesPage({ label, records: page, hasMore: Boolean(apiNextPage) })

    if (!apiNextPage) {
      return {
        records,
        nextPageToken: null,
        hasMore: false,
        newStartPageToken,
      }
    }

    if (records.length > 0) {
      return {
        records,
        nextPageToken: encodePageToken('changes', apiNextPage),
        hasMore: true,
        newStartPageToken: null,
      }
    }

    // Every change on this page was filtered out (drive-level changes, or
    // shared-drive files leaking into a user feed). Keep going rather than
    // returning an empty page, which would end the stream early.
    token = apiNextPage
  }

  console.warn(
    `⚠️ ${label}: ${MAX_EMPTY_PAGE_SKIPS} consecutive changes pages yielded nothing — pausing this run; the cursor is not advanced, so the next run replays from the same point.`,
  )
  return {
    records: [],
    nextPageToken: null,
    hasMore: false,
    newStartPageToken: null,
  }
}

/**
 * Turn a changes page into landable records, one per file id (a file can appear
 * more than once in a page; the feed is chronological, so the last entry wins).
 */
export function changesToRecords({
  changes,
  userEmail,
  driveId,
}: {
  changes: any[] | undefined
  userEmail: string | null
  driveId: string | null
}): DriveRecord[] {
  if (!changes?.length) return []

  const byFileId = new Map<string, DriveRecord>()

  for (const change of changes) {
    // `drive` changes are shared-drive metadata (name, membership) — the
    // WorkspaceDrives model owns those.
    if (change.changeType && change.changeType !== 'file') continue

    const fileId: string | undefined = change.fileId ?? change.file?.id
    if (!fileId) continue

    const file = change.file
    const listedBy = driveId ?? userEmail ?? ''

    // Removed: Drive tells us the file left this feed but not why — permanently
    // deleted, or this stream simply lost visibility. Both mean "stop claiming
    // this stream can see it"; dbt decides what that implies for the file
    // overall. Metadata is absent on removals, hence the tombstone.
    if (change.removed || !file) {
      byFileId.set(fileId, {
        id: fileId,
        _deleted: true,
        _deleted_reason: 'removed',
        // A removal carries no file metadata, so we can't tell whether this
        // user owned it. The kind is cosmetic here: dbt matches a tombstone to
        // a file by STREAM, not by kind (see base_google_drive_files.sql).
        _stream_kind: driveId ? 'drive' : 'user_owned',
        _listed_by: listedBy,
        _updated_at: change.time,
      } satisfies DriveTombstoneRecord)
      continue
    }

    // A shared-drive file surfacing in a user's feed. Its own drive stream
    // lists it (once, with correct provenance) — landing it here too would
    // duplicate it per member.
    if (!driveId && file.driveId) continue

    // Trashed files have never been landed (the full listing filters
    // `trashed = false`), so a trash event is a disappearance like any other.
    if (file.trashed) {
      byFileId.set(fileId, {
        id: fileId,
        _deleted: true,
        _deleted_reason: 'trashed',
        _stream_kind: resolveStreamKind({ file, userEmail, driveId }),
        _listed_by: listedBy,
        _updated_at: change.time ?? file.modifiedTime,
      } satisfies DriveTombstoneRecord)
      continue
    }

    byFileId.set(fileId, {
      ...file,
      _stream_kind: resolveStreamKind({ file, userEmail, driveId }),
      _listed_by: listedBy,
      _updated_at: file.modifiedTime,
    } as DriveFileRecord)
  }

  return [...byFileId.values()]
}

/**
 * Which listing pass this file WOULD have come from in a full re-list. The
 * changes feed doesn't split into owned / shared-with-me passes, so we
 * reconstruct the distinction from ownership — it's what dbt's dedup precedence
 * keys on (an owner row carries `permissions[]`; a shared-with-me row doesn't).
 */
function resolveStreamKind({
  file,
  userEmail,
  driveId,
}: {
  file: any
  userEmail: string | null
  driveId: string | null
}): DriveStreamKind {
  if (driveId) return 'drive'
  const owner = userEmail?.toLowerCase()
  const owners: string[] = (file.owners ?? [])
    .map((o: any) => o?.emailAddress?.toLowerCase())
    .filter(Boolean)
  return owner && owners.includes(owner) ? 'user_owned' : 'user_shared_with_me'
}

function relistMarker(
  streamKind: DriveStreamKind,
  listedBy: string,
): DriveRelistMarkerRecord {
  return {
    id: '__drive_relist_complete__',
    _relist_complete: true,
    _stream_kind: streamKind,
    _listed_by: listedBy,
    _updated_at: new Date().toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

export const workspaceDriveFilesHandler: ModelHandler = {
  tableName: 'google_drive_files',

  async fetchRecords({
    syncConfig,
    stream,
    pageToken,
    syncToken,
    limit,
  }: {
    syncConfig: SyncConfig
    stream: { identifier: string; metadata?: any }
    pageToken: string | null
    syncToken?: string | null
    lastSyncTimestamp?: number | null
    limit: number
  }): Promise<{
    records: DriveRecord[]
    nextPageToken: string | null
    nextSyncToken: string | null
    hasMore: boolean
  }> {
    const kind: 'user' | 'drive' = stream.metadata?.kind ?? 'user'
    const pageSize = Math.min(limit || MAX_PAGE_SIZE, MAX_PAGE_SIZE)
    const api: ApiContext = {
      connectionId:
        syncConfig.source.nangoConnection?.nangoProviderConnectionId ?? '',
      providerConfigKey:
        syncConfig.source.nangoConnection?.providerConfigKey ?? '',
      accessToken: '', // filled in below, once we know who to impersonate
    }

    const isDriveStream = kind === 'drive'
    const driveId: string | null = isDriveStream
      ? (stream.metadata?.driveId ?? stream.identifier)
      : null
    const userEmail: string | null = isDriveStream
      ? null
      : (stream.metadata?.userEmail ?? stream.identifier)

    // Shared drives have no owner, so we act as a member resolved at discovery.
    const actingUser: string = isDriveStream
      ? (stream.metadata?.impersonateEmail ??
        stream.metadata?.adminEmail ??
        resolveAdminEmail(syncConfig))
      : userEmail!
    const label = isDriveStream
      ? `shared drive ${stream.metadata?.driveName ?? driveId}`
      : userEmail!

    const skipRefusedUser = (error: any) => {
      console.warn(
        `⚠️ Skipping Drive stream for ${label}: Google refused access (${String(error?.message ?? error)}). Likely a suspended/deleted account.`,
      )
      return {
        records: [] as DriveRecord[],
        nextPageToken: null,
        nextSyncToken: null,
        hasMore: false,
      }
    }

    try {
      api.accessToken = await generateAccessTokenForUser({
        syncConfig,
        userEmail: actingUser,
        scopes: [DRIVE_READONLY_SCOPE],
      })
    } catch (error: any) {
      if (!isDriveStream && isPerUserAuthRefusal(error))
        return skipRefusedUser(error)
      throw error
    }

    const cursor = parseCursor(syncToken)
    const { mode, token } = parsePageToken(pageToken)

    // Mode for page 1 comes from the cursor; later pages carry their own (a run
    // that fell back to a full re-list must stay there — see PageMode).
    const dueForFullRelist =
      !cursor ||
      Date.now() - cursor.fullListedAt >= fullRelistIntervalMs(syncConfig)
    const runningChanges =
      mode === 'changes' ||
      (mode === null && cursor !== null && !dueForFullRelist)

    // `mode === 'changes'` implies page 1 found a cursor, so this is really
    // just narrowing for the compiler — but if a stored cursor ever went
    // unparseable mid-run, falling through to the full re-list is the right
    // answer anyway.
    const startToken = token ?? cursor?.startPageToken ?? null
    if (runningChanges && startToken && cursor) {
      try {
        const result = await fetchChangesPage({
          api,
          startToken,
          pageSize,
          userEmail,
          driveId,
          label,
        })
        return {
          records: result.records,
          nextPageToken: result.nextPageToken,
          // Only the final page carries newStartPageToken. Intermediate pages
          // return null so a run that dies mid-feed leaves the old cursor in
          // place and replays, rather than skipping the changes it never read.
          nextSyncToken: result.newStartPageToken
            ? encodeCursor({
                startPageToken: result.newStartPageToken,
                fullListedAt: cursor.fullListedAt,
              })
            : null,
          hasMore: result.hasMore,
        }
      } catch (error: any) {
        if (!isDriveStream && isPerUserAuthRefusal(error))
          return skipRefusedUser(error)
        if (isUnreachableDriveError(error)) {
          console.warn(
            `⚠️ Skipping ${label}: ${actingUser} is not a member (teamDriveMembershipRequired). Add a member to sync it.`,
          )
          return {
            records: [],
            nextPageToken: null,
            nextSyncToken: null,
            hasMore: false,
          }
        }
        // Expired cursor mid-pagination can't be recovered in place (a changes
        // pageToken can't seed files.list), so let the next run start clean.
        if (!isExpiredCursorError(error)) throw error
        if (token) {
          console.warn(
            `⚠️ ${label}: Drive change token expired mid-feed — ending this run; the next one re-lists from scratch.`,
          )
          return {
            records: [],
            nextPageToken: null,
            nextSyncToken: null,
            hasMore: false,
          }
        }
        console.warn(
          `🔁 ${label}: Drive change token expired — falling back to a full re-list and minting a fresh cursor.`,
        )
        // Fall through to the full re-list below.
      }
    }

    // ---- Full re-list -----------------------------------------------------
    // Mint the cursor BEFORE listing so changes made during the crawl are
    // replayed next run instead of being lost in the gap. Only page 1 mints
    // it; later pages return null and the workflow keeps page 1's value.
    let nextSyncToken: string | null = null
    if (!token && mode !== 'shared') {
      try {
        const startPageToken = await fetchStartPageToken(api, driveId)
        nextSyncToken = encodeCursor({
          startPageToken,
          fullListedAt: Date.now(),
        })
      } catch (error: any) {
        if (isUnreachableDriveError(error)) {
          console.warn(
            `⚠️ Skipping ${label}: ${actingUser} is not a member (teamDriveMembershipRequired). Add a member to sync it.`,
          )
          return {
            records: [],
            nextPageToken: null,
            nextSyncToken: null,
            hasMore: false,
          }
        }
        // No cursor means no incremental next run, but the re-list itself is
        // still worth doing — it keeps the data fresh and dbt reconciled.
        console.warn(
          `⚠️ ${label}: could not mint a Drive change cursor (${error?.message}) — this run stays a full re-list.`,
        )
      }
    }

    try {
      const result = isDriveStream
        ? await listDriveFullPage({
            api,
            driveId: driveId!,
            driveLabel: String(stream.metadata?.driveName ?? driveId),
            startToken: token,
            pageSize,
          })
        : await listUserFullPage({
            api,
            userEmail: userEmail!,
            startMode: mode === 'shared' ? 'shared' : 'own',
            startToken: token,
            pageSize,
          })
      return {
        records: result.records,
        nextPageToken: result.nextPageToken,
        nextSyncToken,
        hasMore: result.hasMore,
      }
    } catch (error: any) {
      if (!isDriveStream && isPerUserAuthRefusal(error))
        return skipRefusedUser(error)
      if (isUnreachableDriveError(error)) {
        console.warn(
          `⚠️ Skipping ${label}: ${actingUser} is not a member (teamDriveMembershipRequired). Add a member to sync it.`,
        )
        return {
          records: [],
          nextPageToken: null,
          nextSyncToken: null,
          hasMore: false,
        }
      }
      throw error
    }
  },

  /**
   * One stream per workspace user — suspended included, since former
   * employees' My Drives still own client folders — (their owned +
   * shared-with-me files) plus one per shared drive. Each carries its own
   * cursor — see the header.
   */
  async discoverStreams({
    syncConfig,
  }: {
    syncConfig: SyncConfig
  }): Promise<Array<{ streamIdentifier: string; streamMetadata?: any }>> {
    const adminEmail = resolveAdminEmail(syncConfig)

    const userEmails = await listWorkspaceUsers({ syncConfig, adminEmail })
    const streams: Array<{ streamIdentifier: string; streamMetadata?: any }> =
      userEmails.map((userEmail) => ({
        streamIdentifier: userEmail,
        streamMetadata: { kind: 'user', userEmail },
      }))

    const drives = await listAllSharedDrives({ syncConfig, adminEmail })
    if (drives.length > 0) {
      // The admin can SEE every drive (domain-admin) but can only LIST FILES in
      // drives they belong to, so resolve a real member to impersonate per drive.
      let adminToken: string | null = null
      try {
        adminToken = await mintToken({
          syncConfig,
          userEmail: adminEmail,
          scopes: [DRIVE_READONLY_SCOPE],
        })
      } catch (error: any) {
        console.warn(
          `⚠️ Could not mint a Drive token to resolve drive membership: ${error?.message}`,
        )
      }

      for (const drive of drives) {
        let impersonateEmail = adminEmail
        if (adminToken) {
          try {
            const members = await fetchDriveMembers({
              driveId: drive.id,
              accessToken: adminToken,
            })
            impersonateEmail = pickImpersonationTarget(members, adminEmail)
          } catch (error: any) {
            console.warn(
              `⚠️ Could not read membership of drive "${drive.name ?? drive.id}" (${error?.message}) — will try as ${adminEmail}`,
            )
          }
        }
        streams.push({
          streamIdentifier: `drive:${drive.id}`,
          streamMetadata: {
            kind: 'drive',
            driveId: drive.id,
            driveName: drive.name,
            adminEmail,
            impersonateEmail,
          },
        })
      }
    }

    console.log(
      `✅ Discovered ${streams.length} Drive streams (${userEmails.length} users, ${drives.length} shared drives)`,
    )
    return streams
  },

  /**
   * Shape of the full re-list request. Kept for the ModelHandler contract and
   * for diagnostics — the real requests are built inline above, because they
   * vary by stream kind and by whether the run is incremental.
   */
  buildApiRequest(pageToken: string | null) {
    const { mode, token } = parsePageToken(pageToken)
    return {
      endpoint: '/drive/v3/files',
      params: {
        q:
          mode === 'shared'
            ? 'sharedWithMe = true and trashed = false'
            : "'me' in owners and trashed = false",
        corpora: 'user',
        pageSize: MAX_PAGE_SIZE,
        fields: LIST_FIELDS,
        ...(token ? { pageToken: token } : {}),
      },
    }
  },
}

/** Stamp provenance onto each raw API file object. */
function toRecords(
  files: any[] | undefined,
  streamKind: DriveStreamKind,
  listedBy: string,
): DriveFileRecord[] {
  if (!files?.length) return []
  return files.map((file: any) => ({
    ...file,
    _stream_kind: streamKind,
    _listed_by: listedBy,
    _updated_at: file.modifiedTime,
  }))
}

const SAMPLE_SIZE = 5

/** `application/vnd.google-apps.spreadsheet` → `spreadsheet`, `image/png` → `png`. */
function shortMime(mimeType?: string): string {
  if (!mimeType) return 'unknown'
  if (mimeType.startsWith('application/vnd.google-apps.')) {
    return mimeType.slice('application/vnd.google-apps.'.length)
  }
  return mimeType.split('/').pop() ?? mimeType
}

/**
 * What an incremental page actually contained. Deliberately terser than
 * logPage: the interesting number is how little came back, and whether any of
 * it was a disappearance.
 */
function logChangesPage({
  label,
  records,
  hasMore,
}: {
  label: string
  records: DriveRecord[]
  hasMore: boolean
}): void {
  const tombstones = records.filter(
    (r) => (r as DriveTombstoneRecord)._deleted,
  ) as DriveTombstoneRecord[]
  const changed = records.length - tombstones.length

  if (records.length === 0) {
    console.log(`🔄 ${label}: no changes${hasMore ? ' on this page' : ''}`)
    return
  }

  const removed = tombstones.filter(
    (t) => t._deleted_reason === 'removed',
  ).length
  const trashed = tombstones.length - removed
  console.log(
    `🔄 ${label}: ${changed} changed, ${tombstones.length} gone ` +
      `(${removed} removed/lost access, ${trashed} trashed)` +
      `${hasMore ? ' — more pages follow' : ''}`,
  )

  const sample = records
    .slice(0, SAMPLE_SIZE)
    .map((r) => {
      const tombstone = (r as DriveTombstoneRecord)._deleted
      if (tombstone) return `${r.id} [gone]`
      const file = r as DriveFileRecord
      return `"${(file.name ?? '(unnamed)').slice(0, 60)}" [${shortMime(file.mimeType)}]`
    })
    .join(', ')
  const more =
    records.length > SAMPLE_SIZE
      ? ` …+${records.length - SAMPLE_SIZE} more`
      : ''
  console.log(`   ↳ ${sample}${more}`)
}

/**
 * Log what a page actually contained — file names, types, and how they're
 * shared. Bounded to a handful of samples so a 100-file page stays one or two
 * readable lines, but enough to confirm we're pulling the right things (and to
 * eyeball external sharing) without querying the warehouse.
 */
function logPage({
  label,
  records,
  pageToken,
  hasMore,
}: {
  label: string
  records: DriveFileRecord[]
  /** Incoming token — null on the first page; opaque thereafter. */
  pageToken: string | null
  hasMore: boolean
}): void {
  // fetchRecords is stateless per call, so there's no page counter to print —
  // the first page is identifiable and later ones are tagged by token suffix.
  const page = pageToken ? `page @${pageToken.slice(-6)}` : 'page 1'

  if (records.length === 0) {
    console.log(`📂 ${label} ${page}: no files`)
    return
  }

  const folders = records.filter(
    (r) => r.mimeType === 'application/vnd.google-apps.folder',
  ).length

  // Most common types on this page, so the shape of the data is visible.
  const typeCounts = new Map<string, number>()
  for (const r of records) {
    const t = shortMime(r.mimeType)
    typeCounts.set(t, (typeCounts.get(t) ?? 0) + 1)
  }
  const types = [...typeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([t, n]) => `${t} x${n}`)
    .join(', ')

  const sample = records
    .slice(0, SAMPLE_SIZE)
    .map((r) => {
      const name = (r.name ?? '(unnamed)').slice(0, 60)
      return `"${name}" [${shortMime(r.mimeType)}]`
    })
    .join(', ')
  const more =
    records.length > SAMPLE_SIZE
      ? ` …+${records.length - SAMPLE_SIZE} more`
      : ''

  console.log(
    `📂 ${label} ${page}: ${records.length} items ` +
      `(${folders} folder${folders === 1 ? '' : 's'}) — ${types}` +
      `${hasMore ? ' — more pages follow' : ''}`,
  )
  console.log(`   ↳ ${sample}${more}`)

  // Sharing summary: the reason this source exists, so surface it per page.
  // "External" here is judged against the listing account's own domain, which
  // is a good-enough signal for a log line (dbt does the authoritative call
  // against the configured internal_domains).
  const listerDomain = label.split('@')[1]?.split(' ')[0]?.toLowerCase()
  let sharedCount = 0
  let publicLinks = 0
  const externalGrantees = new Set<string>()
  for (const r of records) {
    if (r.shared) sharedCount++
    for (const p of r.permissions ?? []) {
      if (p.type === 'anyone') publicLinks++
      const domain =
        p.domain?.toLowerCase() ??
        p.emailAddress?.split('@')[1]?.toLowerCase() ??
        null
      if (
        domain &&
        listerDomain &&
        domain !== listerDomain &&
        !domain.endsWith('.iam.gserviceaccount.com')
      ) {
        externalGrantees.add(p.emailAddress?.toLowerCase() ?? domain)
      }
    }
  }
  if (sharedCount > 0 || publicLinks > 0 || externalGrantees.size > 0) {
    const guests = [...externalGrantees].slice(0, SAMPLE_SIZE).join(', ')
    const guestsMore =
      externalGrantees.size > SAMPLE_SIZE
        ? ` …+${externalGrantees.size - SAMPLE_SIZE} more`
        : ''
    console.log(
      `   ↳ sharing: ${sharedCount} shared, ${publicLinks} public link(s), ` +
        `${externalGrantees.size} external grantee(s)` +
        (guests ? ` — ${guests}${guestsMore}` : ''),
    )
  }
}
