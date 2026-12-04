/**
 * The shape of `sources.config` for a Google Sheets source, plus the validator
 * both write paths share.
 *
 * Deliberately pure and dependency-free (no `'use node'`, no Convex imports):
 * the create path runs inside a V8 mutation (`ingestion/connections.ts`), the
 * edit path inside another, and the handler reads the same shape from a Node
 * action. One definition, three callers.
 *
 * One source row = one spreadsheet. Its tabs become streams, and each stream
 * gets its own landing table and its own watermark.
 */

import { slugifyTableName } from './sheet'

/** Re-read window for tabs that have a watermark column, in days. */
export const DEFAULT_LOOKBACK_DAYS = 30

export interface GoogleSheetTabConfig {
  /**
   * Sheets' own numeric tab id. Stable across renames, which is why it — and
   * not the title — is the stream identity.
   */
  sheetId: number
  /** Title at the time it was configured; refreshed on every discovery. */
  tabTitle: string
  /** Landing table, within the connection's dataset. */
  tableName: string
  /** 1-based row holding the column headers. Data starts at headerRow + 1. */
  headerRow: number
  /**
   * Normalized header key to watermark on. Null means the tab is re-read in
   * full every sync, which is the right default for a sheet with no reliable
   * "last touched" column — dbt dedupes.
   */
  watermarkColumn: string | null
  /** Per-tab override of the source-level lookback. */
  lookbackDays?: number | null
  /** Normalized header keys to force through serial → ISO date conversion. */
  dateColumns?: string[]
  /** Unchecked in the picker: kept in config, skipped at discovery. */
  enabled: boolean
}

export interface GoogleSheetSourceConfig {
  spreadsheetId: string
  /** Snapshot of the workbook title, for labels in the UI. */
  spreadsheetTitle?: string
  /** Table-name prefix, so two workbooks can share one dataset. */
  tablePrefix: string
  /**
   * Ingest every tab, including ones added later. Tabs still listed in `tabs`
   * keep their settings; anything new gets the defaults.
   */
  allTabs?: boolean
  lookbackDays?: number
  /** Overrides the engine's page size when set. */
  pageSize?: number | null
  tabs: GoogleSheetTabConfig[]
}

/** Pull the spreadsheet id out of a pasted Sheets URL, or pass an id through. */
export function extractSpreadsheetId(input: string): string {
  const trimmed = input.trim()
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/)
  return match ? match[1] : trimmed
}

/** The default landing table for a tab: `<prefix>__<tab slug>`. */
export function defaultTableName({
  tablePrefix,
  tabTitle,
}: {
  tablePrefix: string
  tabTitle: string
}): string {
  const prefix = slugifyTableName(tablePrefix)
  return `${prefix}__${slugifyTableName(tabTitle)}`
}

/** A tab the picker has just discovered, with nothing configured yet. */
export function defaultTabConfig({
  sheetId,
  tabTitle,
  tablePrefix,
}: {
  sheetId: number
  tabTitle: string
  tablePrefix: string
}): GoogleSheetTabConfig {
  return {
    sheetId,
    tabTitle,
    tableName: defaultTableName({ tablePrefix, tabTitle }),
    headerRow: 1,
    watermarkColumn: null,
    enabled: true,
  }
}

const TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Validate a Google Sheets source config, throwing with a message meant to be
 * read by whoever is configuring the sheet.
 *
 * Returns the parsed config so callers can persist the normalized form rather
 * than whatever the client posted.
 */
export function validateGoogleSheetConfig({
  config,
}: {
  config: unknown
}): GoogleSheetSourceConfig {
  if (!config || typeof config !== 'object') {
    throw new Error(
      'A Google Sheets source needs config JSON with a spreadsheetId and tabs.',
    )
  }
  const raw = config as Record<string, unknown>

  const spreadsheetId =
    typeof raw.spreadsheetId === 'string' ? raw.spreadsheetId.trim() : ''
  if (!spreadsheetId) {
    throw new Error(
      'A Google Sheets source requires a spreadsheetId (the id in the sheet ' +
        'URL, e.g. {"spreadsheetId":"1AbC…"}).',
    )
  }

  const tablePrefix =
    typeof raw.tablePrefix === 'string' && raw.tablePrefix.trim()
      ? slugifyTableName(raw.tablePrefix)
      : 'sheet'

  const allTabs = raw.allTabs === true
  const rawTabs = Array.isArray(raw.tabs) ? raw.tabs : []

  const tabs: GoogleSheetTabConfig[] = rawTabs.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`Tab ${index + 1} is not an object.`)
    }
    const tab = entry as Record<string, unknown>

    const sheetId = Number(tab.sheetId)
    if (!Number.isInteger(sheetId)) {
      throw new Error(
        `Tab ${index + 1} is missing its sheetId (the numeric tab id Google ` +
          'reports; it is what survives a rename).',
      )
    }

    const tabTitle = typeof tab.tabTitle === 'string' ? tab.tabTitle.trim() : ''
    if (!tabTitle) {
      throw new Error(`Tab ${index + 1} is missing its title.`)
    }

    const tableName =
      typeof tab.tableName === 'string' && tab.tableName.trim()
        ? tab.tableName.trim()
        : defaultTableName({ tablePrefix, tabTitle })
    if (!TABLE_NAME_PATTERN.test(tableName)) {
      throw new Error(
        `"${tableName}" is not a usable table name for "${tabTitle}". Use ` +
          'letters, digits and underscores, starting with a letter or underscore.',
      )
    }

    const headerRow = tab.headerRow === undefined ? 1 : Number(tab.headerRow)
    if (!Number.isInteger(headerRow) || headerRow < 1) {
      throw new Error(
        `"${tabTitle}" has an invalid header row (${String(tab.headerRow)}). ` +
          'Rows are 1-based, so the first row is 1.',
      )
    }

    const watermarkColumn =
      typeof tab.watermarkColumn === 'string' && tab.watermarkColumn.trim()
        ? tab.watermarkColumn.trim()
        : null

    const lookbackDays =
      tab.lookbackDays === undefined || tab.lookbackDays === null
        ? null
        : Number(tab.lookbackDays)
    if (
      lookbackDays !== null &&
      (!Number.isFinite(lookbackDays) || lookbackDays < 0)
    ) {
      throw new Error(`"${tabTitle}" has an invalid lookback window.`)
    }

    const dateColumns = Array.isArray(tab.dateColumns)
      ? tab.dateColumns.filter(
          (value): value is string => typeof value === 'string' && !!value,
        )
      : undefined

    return {
      sheetId,
      tabTitle,
      tableName,
      headerRow,
      watermarkColumn,
      ...(lookbackDays === null ? {} : { lookbackDays }),
      ...(dateColumns && dateColumns.length ? { dateColumns } : {}),
      enabled: tab.enabled !== false,
    }
  })

  if (!allTabs && !tabs.some((tab) => tab.enabled)) {
    throw new Error(
      'Pick at least one tab to ingest, or turn on "every tab in this sheet".',
    )
  }

  // Two tabs writing the same table would interleave different column sets in
  // one landing table — the exact thing one-table-per-tab exists to avoid.
  const seenTables = new Map<string, string>()
  for (const tab of tabs) {
    if (!tab.enabled) continue
    const clash = seenTables.get(tab.tableName)
    if (clash) {
      throw new Error(
        `"${tab.tabTitle}" and "${clash}" would both land in ` +
          `${tab.tableName}. Give one of them a different table name.`,
      )
    }
    seenTables.set(tab.tableName, tab.tabTitle)
  }

  const lookbackDays = Number(raw.lookbackDays)
  const pageSize = Number(raw.pageSize)

  return {
    spreadsheetId,
    ...(typeof raw.spreadsheetTitle === 'string' && raw.spreadsheetTitle
      ? { spreadsheetTitle: raw.spreadsheetTitle }
      : {}),
    tablePrefix,
    ...(allTabs ? { allTabs: true } : {}),
    lookbackDays:
      Number.isFinite(lookbackDays) && lookbackDays >= 0
        ? lookbackDays
        : DEFAULT_LOOKBACK_DAYS,
    ...(Number.isFinite(pageSize) && pageSize > 0 ? { pageSize } : {}),
    tabs,
  }
}

/** Parse a `sources.config` JSON string, validating as it goes. */
export function parseGoogleSheetConfig({
  config,
}: {
  config: string | undefined | null
}): GoogleSheetSourceConfig {
  let parsed: unknown = {}
  if (config) {
    try {
      parsed = JSON.parse(config)
    } catch {
      throw new Error(
        'A Google Sheets source requires valid JSON in its config.',
      )
    }
  }
  return validateGoogleSheetConfig({ config: parsed })
}
