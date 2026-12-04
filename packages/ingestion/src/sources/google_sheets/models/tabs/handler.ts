import { base64ToUtf8, utf8ToBase64 } from '../../../../lib/bytes'

/**
 * The one model behind the Google Sheets source: every selected tab is a
 * stream.
 *
 * Streams rather than models-per-tab (the shape Tiller uses) because the tabs
 * are not known until someone picks them. A stream gets its own watermark
 * (`streamSyncs.lastSyncToken` is keyed by stream identifier) and, through
 * `tableNameForStream`, its own landing table — which is what dbt wants, since
 * one table holding several tabs' column sets would be no use to anyone.
 *
 * The stream identifier is the tab's numeric `sheetId`, not its title: Sheets
 * keeps the id across a rename, so renaming a tab in Google keeps its
 * watermark and its table instead of silently re-reading the whole sheet into
 * a new one.
 */

import type { ModelHandler } from '../../../types'
import {
  fetchColumnFormats,
  fetchRowRange,
  listTabs,
  resolveGoogleSheetSettings,
  type GoogleSheetSettings,
} from '../../client'
import {
  DEFAULT_LOOKBACK_DAYS,
  defaultTabConfig,
  type GoogleSheetTabConfig,
} from '../../configSchema'
import {
  a1Range,
  incrementalFloor,
  isBlankRow,
  maxIso,
  normalizeHeaderRow,
  resolveDateColumns,
  rowsToRecords,
  type SheetRecord,
} from '../../sheet'

/**
 * How many row ranges one fetchRecords call will read past before giving up on
 * finding a record to return.
 *
 * `syncUtils.syncPage` treats a zero-record page as end-of-stream — it drops
 * the handler's nextPageToken — so returning an empty page mid-tab silently
 * truncates the sync. That is the NORMAL case on an incremental run, where
 * most of the sheet is older than the watermark and the first ranges match
 * nothing. Reading on within the call avoids the whole class of problem. The
 * cap only exists so a pathological sheet can't spin forever; at the default
 * page size it covers ~100k rows.
 */
const MAX_EMPTY_RANGE_SKIPS = 200

/** Clamp for the per-request row count. */
const MIN_PAGE_SIZE = 100
const MAX_PAGE_SIZE = 5000

export const GOOGLE_SHEET_TABS_MODEL = 'GoogleSheetTabs'

/** What `discoverStreams` hands each stream, and what the crawl reads. */
export interface GoogleSheetStreamMetadata {
  sheetId: number
  /** The tab's CURRENT title, re-read at discovery. */
  tabTitle: string
  tableName: string
  headerRow: number
  watermarkColumn: string | null
  lookbackDays: number
  dateColumns?: string[]
}

interface GoogleSheetPageToken {
  /** Resolved once per sync on the first page, then carried. */
  tab: string
  headers: string[]
  /** Normalized keys whose serials convert back to ISO dates. */
  dateColumns: string[]
  /** 1-based sheet row the next range starts at. */
  nextRow: number
  /** Highest watermark value seen so far in this crawl. */
  maxWatermark: string | null
}

function encodePageToken(token: GoogleSheetPageToken): string {
  return utf8ToBase64(JSON.stringify(token))
}

function decodePageToken({ token }: { token: string }): GoogleSheetPageToken {
  const parsed = JSON.parse(base64ToUtf8(token))
  if (
    typeof parsed?.tab !== 'string' ||
    !Array.isArray(parsed?.headers) ||
    typeof parsed?.nextRow !== 'number'
  ) {
    throw new Error('Malformed Google Sheets page token')
  }
  return {
    tab: parsed.tab,
    headers: parsed.headers,
    dateColumns: Array.isArray(parsed.dateColumns) ? parsed.dateColumns : [],
    nextRow: parsed.nextRow,
    maxWatermark:
      typeof parsed.maxWatermark === 'string' ? parsed.maxWatermark : null,
  }
}

export function streamIdentifierFor({ sheetId }: { sheetId: number }): string {
  return `sheet_${sheetId}`
}

/**
 * Decide the watermark to persist for the next run.
 *
 * Advance ONLY once the tab has been read to the end. The crawl walks the
 * sheet top to bottom, but nothing guarantees a hand-maintained tab is sorted
 * by its watermark column, so the highest value is not reliably in the early
 * rows — persisting the running max mid-crawl would move the watermark past
 * rows we have not read yet and skip them permanently. Stopping short just
 * re-walks the tab next run, which is cheap and cannot lose data.
 */
export function resolveNextSyncToken({
  hasMore,
  maxWatermark,
  syncToken,
}: {
  hasMore: boolean
  maxWatermark: string | null
  syncToken: string | null
}): string | null {
  if (hasMore) return syncToken ?? null
  // Never move the watermark BACKWARDS: a run that matched nothing has no max
  // to offer.
  return maxIso(syncToken ?? null, maxWatermark)
}

/**
 * Which tabs this sync reads, resolved against the workbook as it is NOW.
 *
 * Config is matched by sheetId first and title second, so a tab that was
 * renamed after it was configured still resolves. A configured tab that has
 * since been deleted is logged and skipped rather than failing the sync — one
 * tab disappearing should not stop the others landing — but a config where
 * NOTHING resolves is a real misconfiguration and throws.
 */
export function selectStreamTabs({
  config,
  liveTabs,
}: {
  config: {
    allTabs?: boolean
    lookbackDays?: number
    tablePrefix: string
    tabs: GoogleSheetTabConfig[]
  }
  liveTabs: Array<{ sheetId: number; title: string }>
}): GoogleSheetStreamMetadata[] {
  const configById = new Map(config.tabs.map((tab) => [tab.sheetId, tab]))
  const configByTitle = new Map(config.tabs.map((tab) => [tab.tabTitle, tab]))
  const sourceLookback = config.lookbackDays ?? DEFAULT_LOOKBACK_DAYS

  const toMetadata = (
    tab: GoogleSheetTabConfig,
    title: string,
  ): GoogleSheetStreamMetadata => ({
    sheetId: tab.sheetId,
    tabTitle: title,
    tableName: tab.tableName,
    headerRow: tab.headerRow,
    watermarkColumn: tab.watermarkColumn,
    lookbackDays: tab.lookbackDays ?? sourceLookback,
    ...(tab.dateColumns?.length ? { dateColumns: tab.dateColumns } : {}),
  })

  if (config.allTabs) {
    // Every tab, with a configured tab keeping its settings and a tab added
    // since getting the defaults. That is the point of the toggle.
    return liveTabs.map((live) => {
      const configured =
        configById.get(live.sheetId) ?? configByTitle.get(live.title)
      const tab =
        configured ??
        defaultTabConfig({
          sheetId: live.sheetId,
          tabTitle: live.title,
          tablePrefix: config.tablePrefix,
        })
      return toMetadata({ ...tab, sheetId: live.sheetId }, live.title)
    })
  }

  const liveById = new Map(liveTabs.map((tab) => [tab.sheetId, tab]))
  const liveByTitle = new Map(liveTabs.map((tab) => [tab.title, tab]))

  const selected: GoogleSheetStreamMetadata[] = []
  const missing: string[] = []
  for (const tab of config.tabs) {
    if (!tab.enabled) continue
    const live = liveById.get(tab.sheetId) ?? liveByTitle.get(tab.tabTitle)
    if (!live) {
      missing.push(tab.tabTitle)
      continue
    }
    selected.push(toMetadata({ ...tab, sheetId: live.sheetId }, live.title))
  }

  if (missing.length > 0) {
    console.warn(
      `⚠️ Google Sheets: configured tab(s) ${missing
        .map((t) => `"${t}"`)
        .join(', ')} are no longer in the spreadsheet — skipping. ` +
        `Tabs present: ${liveTabs.map((t) => `"${t.title}"`).join(', ')}.`,
    )
  }

  if (selected.length === 0) {
    throw new Error(
      'None of the configured tabs are in the spreadsheet any more. ' +
        `Configured: ${config.tabs
          .filter((t) => t.enabled)
          .map((t) => `"${t.tabTitle}"`)
          .join(', ')}. Present: ${liveTabs
          .map((t) => `"${t.title}"`)
          .join(', ')}.`,
    )
  }

  return selected
}

function readMetadata({ stream }: { stream: { metadata?: any } }) {
  const metadata = stream.metadata as GoogleSheetStreamMetadata | undefined
  if (!metadata?.tabTitle || !metadata?.tableName) {
    throw new Error(
      'Google Sheets stream is missing its metadata (tab title and table ' +
        'name). Re-run the sync so streams are re-discovered.',
    )
  }
  return metadata
}

/**
 * Read the header row and work out which columns hold dates.
 *
 * The date question is settled from the sheet's own cell formats rather than
 * from column names: values are read UNFORMATTED so money stays numeric, which
 * makes every date a bare serial, and only the format says which serials are
 * dates. The header-name heuristic survives inside `resolveDateColumns` as a
 * fallback for a column whose sampled cells were empty.
 */
async function resolveHeader({
  syncConfig,
  settings,
  metadata,
}: {
  syncConfig: any
  settings: GoogleSheetSettings
  metadata: GoogleSheetStreamMetadata
}): Promise<{ headers: string[]; dateColumns: string[] }> {
  const headerRows = await fetchRowRange({
    syncConfig,
    settings,
    range: a1Range({
      tabTitle: metadata.tabTitle,
      startRow: metadata.headerRow,
      endRow: metadata.headerRow,
    }),
  })
  const headers = normalizeHeaderRow({ headerRow: headerRows[0] ?? [] })
  if (headers.length === 0) {
    throw new Error(
      `Google Sheets tab "${metadata.tabTitle}" has nothing in row ` +
        `${metadata.headerRow} — nothing to map records onto. Check the ` +
        'header row setting for this tab.',
    )
  }

  const formatsByTab = await fetchColumnFormats({
    syncConfig,
    settings,
    tabs: [
      {
        sheetId: metadata.sheetId,
        title: metadata.tabTitle,
        headerRow: metadata.headerRow,
      },
    ],
  })

  const dateColumns = resolveDateColumns({
    headers,
    numberFormatTypes: formatsByTab.get(metadata.sheetId),
    overrides: metadata.dateColumns,
  })

  return { headers, dateColumns }
}

export const googleSheetTabsHandler: ModelHandler = {
  // Every stream overrides this through tableNameForStream; it is only the
  // fallback for a stream that somehow arrives without metadata.
  tableName: 'google_sheet_rows',

  tableNameForStream({ stream }) {
    const metadata = stream.metadata as GoogleSheetStreamMetadata | undefined
    return metadata?.tableName ?? null
  },

  async discoverStreams({ syncConfig }) {
    const settings = resolveGoogleSheetSettings({ syncConfig })
    const liveTabs = await listTabs({ syncConfig, settings })

    const streams = selectStreamTabs({ config: settings.config, liveTabs })

    console.log(
      `📗 Google Sheets "${settings.config.spreadsheetTitle ?? settings.spreadsheetId}": ` +
        `${streams.length} tab stream(s) — ` +
        streams.map((s) => `${s.tabTitle} → ${s.tableName}`).join(', '),
    )

    return streams.map((metadata) => ({
      streamIdentifier: streamIdentifierFor({ sheetId: metadata.sheetId }),
      streamMetadata: metadata,
    }))
  },

  async fetchRecords({ syncConfig, stream, pageToken, syncToken, limit }) {
    const settings = resolveGoogleSheetSettings({ syncConfig })
    const metadata = readMetadata({ stream })

    let state: GoogleSheetPageToken
    if (pageToken) {
      state = decodePageToken({ token: pageToken })
    } else {
      const { headers, dateColumns } = await resolveHeader({
        syncConfig,
        settings,
        metadata,
      })
      state = {
        tab: metadata.tabTitle,
        headers,
        dateColumns,
        nextRow: metadata.headerRow + 1,
        maxWatermark: null,
      }
    }

    const pageSize = Math.min(
      Math.max(settings.config.pageSize ?? limit, MIN_PAGE_SIZE),
      MAX_PAGE_SIZE,
    )

    // A watermark column that is no longer in the sheet degrades to a full
    // re-read rather than throwing: re-reading is safe (dbt dedupes), and
    // failing the stream over a renamed column would lose the tab entirely.
    let watermarkColumn = metadata.watermarkColumn
    if (watermarkColumn && !state.headers.includes(watermarkColumn)) {
      console.warn(
        `⚠️ Google Sheets "${metadata.tabTitle}": watermark column ` +
          `"${watermarkColumn}" is not in the header row ` +
          `(${state.headers.join(', ')}) — reading the tab in full.`,
      )
      watermarkColumn = null
    }

    const floor = watermarkColumn
      ? incrementalFloor({
          syncToken: syncToken ?? null,
          lookbackDays: metadata.lookbackDays,
        })
      : null

    const records: SheetRecord[] = []
    let maxWatermark = state.maxWatermark
    let nextRow = state.nextRow
    let hasMore = true
    let rangesRead = 0
    let rowsScanned = 0

    // Read on until this call has something to return (see
    // MAX_EMPTY_RANGE_SKIPS) or the tab is exhausted.
    while (
      hasMore &&
      records.length === 0 &&
      rangesRead < MAX_EMPTY_RANGE_SKIPS
    ) {
      const rows = await fetchRowRange({
        syncConfig,
        settings,
        range: a1Range({
          tabTitle: state.tab,
          startRow: nextRow,
          endRow: nextRow + pageSize - 1,
        }),
      })
      rangesRead += 1
      rowsScanned += rows.length

      // Sheets trims trailing blank rows, so a short range IS the end of the
      // used grid.
      hasMore = rows.length === pageSize

      const mapped = rowsToRecords({
        headers: state.headers,
        rows,
        firstRowNumber: nextRow,
        tabTitle: state.tab,
        dateColumns: state.dateColumns,
      })

      mapped.forEach((record, index) => {
        if (isBlankRow({ row: rows[index] })) return

        const watermarkValue = watermarkColumn ? record[watermarkColumn] : null
        const watermark =
          typeof watermarkValue === 'string' ? watermarkValue : null
        maxWatermark = maxIso(maxWatermark, watermark)

        // A row with no usable watermark is always landed — we can't judge it,
        // and dropping it would lose it for good.
        if (floor && watermark && watermark < floor) return

        records.push({ ...record, _updated_at: watermark })
      })

      nextRow += rows.length
    }

    console.log(
      `📗 Google Sheets ${state.tab} → ${metadata.tableName}: ` +
        `${records.length} records from ${rowsScanned} rows ` +
        `(${rangesRead} range${rangesRead === 1 ? '' : 's'}, through row ${nextRow - 1}), ` +
        `hasMore=${hasMore}, header row ${metadata.headerRow}` +
        (watermarkColumn
          ? `, watermark=${watermarkColumn}${floor ? ` >= ${floor}` : ' (full backfill)'}`
          : ', full re-read') +
        (state.dateColumns.length
          ? `, dates=[${state.dateColumns.join(', ')}]`
          : ''),
    )

    return {
      records,
      nextPageToken: hasMore
        ? encodePageToken({ ...state, nextRow, maxWatermark })
        : null,
      nextSyncToken: resolveNextSyncToken({
        hasMore,
        maxWatermark,
        syncToken: syncToken ?? null,
      }),
      hasMore,
    }
  },

  buildApiRequest(pageToken: string | null) {
    const nextRow = pageToken
      ? decodePageToken({ token: pageToken }).nextRow
      : null
    return {
      endpoint: '/v4/spreadsheets/{spreadsheetId}/values/{tab}',
      params: nextRow === null ? {} : { startRow: nextRow },
    }
  },
}
