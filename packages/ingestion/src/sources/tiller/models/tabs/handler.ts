import { base64ToUtf8, utf8ToBase64 } from '../../../../lib/bytes'

/**
 * Tiller tab handlers.
 *
 * Every Tiller tab is the same shape of problem — a header row and an
 * append-mostly grid — so there is one factory here and a handler per tab,
 * rather than one streamable model fanning out over tabs. Separate models give
 * each tab its own landing table (and its own watermark), which is what dbt
 * wants; a single table holding four different column sets would not be.
 */

import type { ModelHandler } from '../../../types'
import {
  fetchRowRange,
  resolveTabTitle,
  resolveTillerSettings,
} from '../../client'
import {
  a1Range,
  incrementalFloor,
  isBlankRow,
  maxIso,
  normalizeHeaderRow,
  rowsToRecords,
  type TillerRecord,
} from '../../sheet'

/**
 * How many row ranges one fetchRecords call will read past before giving up on
 * finding a record to return.
 *
 * `syncUtils.syncPage` treats a zero-record page as end-of-stream — it drops
 * the handler's nextPageToken — so returning an empty page mid-tab silently
 * truncates the sync. That is the NORMAL case here: on an incremental run most
 * of the sheet is older than the watermark, so the first ranges match nothing.
 * Reading on within the call avoids the whole class of problem. The cap only
 * exists so a pathological sheet can't spin forever; at the default page size
 * it covers ~100k rows, several times the largest tab.
 */
const MAX_EMPTY_RANGE_SKIPS = 200

/** Clamp for the per-request row count. */
const MIN_PAGE_SIZE = 100
const MAX_PAGE_SIZE = 5000

interface TillerPageToken {
  /** Resolved once per sync on the first page, then carried. */
  tab: string
  headers: string[]
  /** 1-based sheet row the next range starts at. */
  nextRow: number
  /** Highest watermark value seen so far in this crawl. */
  maxWatermark: string | null
}

function encodePageToken(token: TillerPageToken): string {
  return utf8ToBase64(JSON.stringify(token))
}

function decodePageToken({ token }: { token: string }): TillerPageToken {
  const parsed = JSON.parse(base64ToUtf8(token))
  if (
    typeof parsed?.tab !== 'string' ||
    !Array.isArray(parsed?.headers) ||
    typeof parsed?.nextRow !== 'number'
  ) {
    throw new Error('Malformed Tiller page token')
  }
  return {
    tab: parsed.tab,
    headers: parsed.headers,
    nextRow: parsed.nextRow,
    maxWatermark:
      typeof parsed.maxWatermark === 'string' ? parsed.maxWatermark : null,
  }
}

/**
 * Pick the column an incremental run watermarks on — the first candidate the
 * tab actually has. Candidates are normalized keys (see `sheet.normalizeHeader`).
 */
export function pickWatermarkColumn({
  headers,
  candidates,
}: {
  headers: string[]
  candidates: string[]
}): string | null {
  return candidates.find((candidate) => headers.includes(candidate)) ?? null
}

/**
 * Decide the watermark to persist for the next run.
 *
 * Advance ONLY once the tab has been read to the end. The crawl walks the
 * sheet top to bottom, but Tiller does not keep the tabs sorted by the
 * watermark column, so the highest value is not reliably in the early rows —
 * persisting the running max mid-crawl would move the watermark past rows we
 * have not read yet and skip them permanently. Stopping short just re-walks
 * the tab next run, which is cheap and cannot lose data.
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

export function createTillerTabHandler({
  tableName,
  tabCandidates,
  watermarkColumns,
}: {
  tableName: string
  /** Tab names to accept, best first. */
  tabCandidates: string[]
  /**
   * Normalized header keys to watermark on, best first. Empty means the tab is
   * small enough to re-read in full every night (dbt dedupes).
   */
  watermarkColumns: string[]
}): ModelHandler {
  const label = tabCandidates[0]

  return {
    tableName,

    async fetchRecords({ syncConfig, pageToken, syncToken, limit }) {
      const settings = resolveTillerSettings({ syncConfig })

      let state: TillerPageToken
      if (pageToken) {
        state = decodePageToken({ token: pageToken })
      } else {
        const tab = await resolveTabTitle({
          syncConfig,
          settings,
          candidates: tabCandidates,
        })
        const headerRows = await fetchRowRange({
          syncConfig,
          settings,
          range: a1Range({ tabTitle: tab, startRow: 1, endRow: 1 }),
        })
        const headers = normalizeHeaderRow({ headerRow: headerRows[0] ?? [] })
        if (headers.length === 0) {
          throw new Error(
            `Tiller tab "${tab}" has an empty header row — nothing to map ` +
              `records onto.`,
          )
        }
        state = { tab, headers, nextRow: 2, maxWatermark: null }
      }

      const pageSize = Math.min(
        Math.max(settings.pageSize ?? limit, MIN_PAGE_SIZE),
        MAX_PAGE_SIZE,
      )

      const watermarkColumn = pickWatermarkColumn({
        headers: state.headers,
        candidates: watermarkColumns,
      })
      const floor = watermarkColumn
        ? incrementalFloor({
            syncToken: syncToken ?? null,
            lookbackDays: settings.lookbackDays,
          })
        : null

      const records: TillerRecord[] = []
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
        })

        mapped.forEach((record, index) => {
          if (isBlankRow({ row: rows[index] })) return

          const watermarkValue = watermarkColumn
            ? record[watermarkColumn]
            : null
          const watermark =
            typeof watermarkValue === 'string' ? watermarkValue : null
          maxWatermark = maxIso(maxWatermark, watermark)

          // A row with no usable watermark is always landed — we can't judge
          // it, and dropping it would lose it for good.
          if (floor && watermark && watermark < floor) return

          records.push({ ...record, _updated_at: watermark })
        })

        nextRow += rows.length
      }

      console.log(
        `📗 Tiller ${label}: ${records.length} records from ${rowsScanned} rows ` +
          `(${rangesRead} range${rangesRead === 1 ? '' : 's'}, through row ${nextRow - 1}), ` +
          `hasMore=${hasMore}` +
          (watermarkColumn
            ? `, watermark=${watermarkColumn}${floor ? ` >= ${floor}` : ' (full backfill)'}`
            : ', full refresh'),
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
        : 2
      return {
        endpoint: `/v4/spreadsheets/{spreadsheetId}/values/${label}`,
        params: { startRow: nextRow },
      }
    },
  }
}

/**
 * Transactions — the big one, and the only tab Tiller actively rewrites, so it
 * watermarks on `Date Added` with a lookback rather than the transaction date.
 */
export const tillerTransactionsHandler = createTillerTabHandler({
  tableName: 'transactions',
  tabCandidates: ['Transactions'],
  watermarkColumns: ['date_added', 'date'],
})

/**
 * Balance History — append-only daily balance snapshots, keyed by `Balance ID`.
 * No `Date Added` column, so the balance date is the watermark.
 */
export const tillerBalanceHistoryHandler = createTillerTabHandler({
  tableName: 'balance_history',
  tabCandidates: ['Balance History', 'Balances'],
  watermarkColumns: ['date_added', 'date'],
})

/** Accounts — tens of rows; re-read in full so renames and closures land. */
export const tillerAccountsHandler = createTillerTabHandler({
  tableName: 'accounts',
  tabCandidates: ['Accounts'],
  watermarkColumns: [],
})

/** Categories — hundreds of rows at most; re-read in full. */
export const tillerCategoriesHandler = createTillerTabHandler({
  tableName: 'categories',
  tabCandidates: ['Categories'],
  watermarkColumns: [],
})
