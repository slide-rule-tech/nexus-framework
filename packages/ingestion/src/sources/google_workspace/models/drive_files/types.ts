// Types for the Google Drive file-metadata model.

/** How a file row was reached — drives dedup precedence in dbt. */
export type DriveStreamKind = 'user_owned' | 'user_shared_with_me' | 'drive'

export interface DrivePermission {
  id?: string
  type?: 'user' | 'group' | 'domain' | 'anyone'
  role?: string
  emailAddress?: string
  domain?: string
  displayName?: string
  deleted?: boolean
  expirationTime?: string
}

/** A Drive file as landed (raw API object + our provenance fields). */
export interface DriveFileRecord {
  id: string
  name?: string
  mimeType?: string
  parents?: string[]
  driveId?: string
  createdTime?: string
  modifiedTime?: string
  owners?: Array<{ emailAddress?: string; displayName?: string }>
  lastModifyingUser?: { emailAddress?: string }
  sharingUser?: { emailAddress?: string }
  shared?: boolean
  permissions?: DrivePermission[]
  size?: string
  quotaBytesUsed?: string
  webViewLink?: string
  trashed?: boolean
  shortcutDetails?: { targetId?: string; targetMimeType?: string }
  /** Which listing pass produced this row. */
  _stream_kind: DriveStreamKind
  /** The user email (My Drive / shared-with-me) or drive id that listed it. */
  _listed_by: string
  /** Drive's modifiedTime, surfaced for the standard landing convention. */
  _updated_at?: string
}

/**
 * A file that the Changes API says is gone — deleted, trashed, or no longer
 * visible to the stream that used to list it.
 *
 * Incremental sync destroyed the old snapshot semantics ("absent from the
 * newest full listing ⇒ deleted"), so disappearance has to be stated
 * explicitly. dbt only honours a tombstone from the SAME stream that produced
 * the file's current metadata row — B losing access to A's document is not A's
 * document being deleted. See base_google_drive_files.sql.
 */
export interface DriveTombstoneRecord {
  id: string
  /** Marks the row as a tombstone. The dbt base model keys off this field. */
  _deleted: true
  /**
   * `removed` — the changes feed dropped it (permanent delete, or this stream
   * lost visibility; Drive does not tell us which). `trashed` — still exists,
   * but in the trash, which the full listing has always excluded.
   */
  _deleted_reason: 'removed' | 'trashed'
  _stream_kind: DriveStreamKind
  _listed_by: string
  /** The change's own timestamp, when Drive gave us one. */
  _updated_at?: string
}

/**
 * Emitted as the LAST record of a completed full re-list of a stream.
 *
 * dbt derives each stream's reconcile watermark from these markers rather than
 * from `max(_ingested_at)`, so a full re-list that dies halfway (which lands
 * fresh rows for only some of the stream's files) cannot advance the watermark
 * and mass-tombstone the files it never reached. Landed only when the stream's
 * final page is reached — the same condition under which the sync token is
 * persisted, so token and marker always agree about whether the run finished.
 */
export interface DriveRelistMarkerRecord {
  /** Sentinel id; the base model filters on `_relist_complete`, not on this. */
  id: '__drive_relist_complete__'
  _relist_complete: true
  _stream_kind: DriveStreamKind
  _listed_by: string
  _updated_at?: string
}

/** Anything this model can land. */
export type DriveRecord =
  DriveFileRecord | DriveTombstoneRecord | DriveRelistMarkerRecord
