/**
 * Pure helpers for reading an arbitrary Google Sheet into landing records.
 *
 * No Convex or Node dependencies, so the parsing rules can be reasoned about
 * (and unit tested) on their own — and so V8 Convex functions can import them.
 *
 * The Tiller source (`../tiller/sheet.ts`) solved most of this first for one
 * known workbook; this is the same logic with the Tiller-specific assumptions
 * lifted into arguments: which row holds the headers, and which columns hold
 * dates.
 */

/**
 * Sheets serial 0 is 1899-12-30, and a serial is days-since-then with the time
 * of day in the fraction.
 */
const SHEETS_EPOCH_MS = Date.UTC(1899, 11, 30)
export const MS_PER_DAY = 86_400_000

/**
 * Header names that usually hold dates. Only a FALLBACK: the authoritative
 * signal is the cell's own number format, read at stream discovery. This
 * covers a column whose first data cell is blank (no format to read) and
 * costs nothing when the format did resolve.
 */
export const DATE_HEADER_PATTERN =
  /(^|_)(date|month|week|day|timestamp|time)(_|$)/

/** Sheets `numberFormat.type` values that mean "this is a date/time". */
const DATE_FORMAT_TYPES = new Set(['DATE', 'DATE_TIME', 'TIME'])

/**
 * Convert a Sheets serial number to an ISO string.
 *
 * Two deliberate choices, both so BigQuery can cast the result:
 *
 *  - A whole-day serial renders date-only (`2026-10-20`) rather than as
 *    midnight, so `safe_cast(... as date)` works without stripping a time.
 *  - A serial carrying a time renders NAIVE (`2020-08-04T08:00:00`, no `Z`).
 *    BigQuery's DATETIME cast rejects a timezone designator, so a trailing `Z`
 *    makes `date(safe_cast(... as datetime))` return NULL for every such row.
 *    The naive form is also the honest one: a Sheets serial is timezone-naive
 *    wall-clock, so `Z` would assert a UTC offset the spreadsheet never stated.
 *
 * Verified the hard way on Tiller: a trailing `Z` silently cost all 12,463
 * `date_added` values and all 10,119 balance dates on its first real sync.
 */
export function sheetsSerialToIso(serial: number): string | null {
  if (!Number.isFinite(serial) || serial <= 0) return null

  const days = Math.floor(serial)
  const fractionMs = Math.round((serial - days) * MS_PER_DAY)
  const date = new Date(SHEETS_EPOCH_MS + days * MS_PER_DAY + fractionMs)
  if (Number.isNaN(date.getTime())) return null

  const iso = date.toISOString()
  // Tolerate float noise in the fraction: anything under a second is midnight.
  return fractionMs < 1000 ? iso.slice(0, 10) : iso.slice(0, 19)
}

/**
 * Turn a header cell into a warehouse-friendly key.
 *
 * `#` becomes `number` BEFORE the general cleanup, because otherwise
 * "Account #" and "Account" both collapse to `account` and one silently
 * overwrites the other.
 */
export function normalizeHeader({
  header,
  index,
}: {
  header: unknown
  index: number
}): string {
  const raw = typeof header === 'string' ? header : String(header ?? '')
  const key = raw
    .replace(/#/g, ' number ')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()

  return key || `column_${index + 1}`
}

/**
 * Normalize a header row, de-duplicating any keys that still collide.
 */
export function normalizeHeaderRow({ headerRow }: { headerRow: unknown[] }) {
  const seen = new Map<string, number>()
  return headerRow.map((header, index) => {
    const base = normalizeHeader({ header, index })
    const priorCount = seen.get(base) ?? 0
    seen.set(base, priorCount + 1)
    return priorCount === 0 ? base : `${base}_${priorCount + 1}`
  })
}

/**
 * A BigQuery-legal table name derived from arbitrary text (a tab title, a
 * spreadsheet title). Table names allow letters, digits and underscores and
 * may not start with a digit, so a tab called "2026 Plan" becomes `t_2026_plan`
 * rather than failing at ensureTable time with an opaque API error.
 */
export function slugifyTableName(value: string): string {
  const slug = value
    .replace(/#/g, ' number ')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()

  if (!slug) return 'sheet'
  return /^[0-9]/.test(slug) ? `t_${slug}` : slug
}

/**
 * Which normalized header keys hold dates.
 *
 * Without overrides, two signals in order:
 *  1. The sheet's own cell number formats, sampled from the rows under the
 *     header. This is the authoritative signal and the reason a generic source
 *     can do what Tiller could only approximate by column name.
 *  2. The header-name heuristic, for a column whose sampled cells were empty
 *     and so offered no format to read.
 *
 * `overrides` REPLACES both rather than adding to them, so it can take a
 * column out as well as put one in. Both directions happen in a
 * hand-maintained sheet: a date column formatted as plain text, and a numeric
 * column someone once formatted as a date, whose values would otherwise be
 * read as serials and land as dates in 1900.
 */
export function resolveDateColumns({
  headers,
  numberFormatTypes,
  overrides,
}: {
  headers: string[]
  /** Per column index, the number-format types seen in the sampled rows. */
  numberFormatTypes?: Array<string[] | undefined>
  overrides?: string[]
}): string[] {
  if (overrides && overrides.length > 0) {
    const explicit = new Set(overrides)
    return headers.filter((header) => explicit.has(header))
  }

  const resolved = new Set<string>()

  headers.forEach((header, index) => {
    const formats = numberFormatTypes?.[index] ?? []
    if (formats.some((type) => DATE_FORMAT_TYPES.has(type))) {
      resolved.add(header)
      return
    }
    // No format evidence at all for this column — fall back to the name.
    if (formats.length === 0 && DATE_HEADER_PATTERN.test(header)) {
      resolved.add(header)
    }
  })

  return headers.filter((header) => resolved.has(header))
}

function normalizeCell({ value, isDate }: { value: unknown; isDate: boolean }) {
  if (value === null || value === undefined || value === '') return null
  if (isDate && typeof value === 'number') return sheetsSerialToIso(value)
  return value
}

export interface SheetRecord {
  [key: string]: unknown
  /** 1-based row in the tab, so a landed row can be traced back to the sheet. */
  _sheet_row: number
  /** The tab it came from — tab names are not unique across spreadsheets. */
  _sheet_tab: string
}

/**
 * Map raw `values.get` rows onto records keyed by the normalized header.
 *
 * Sheets TRIMS trailing empty cells, so a row is routinely shorter than the
 * header — every key is written anyway (missing ones as null) to keep the JSON
 * shape stable across rows.
 */
export function rowsToRecords({
  headers,
  rows,
  firstRowNumber,
  tabTitle,
  dateColumns,
}: {
  headers: string[]
  rows: unknown[][]
  firstRowNumber: number
  tabTitle: string
  dateColumns?: Iterable<string>
}): SheetRecord[] {
  const dateKeys = new Set(dateColumns ?? [])
  const dateFlags = headers.map((header) => dateKeys.has(header))

  return rows.map((row, offset) => {
    const record: SheetRecord = {
      _sheet_row: firstRowNumber + offset,
      _sheet_tab: tabTitle,
    }
    headers.forEach((header, columnIndex) => {
      record[header] = normalizeCell({
        value: row?.[columnIndex],
        isDate: dateFlags[columnIndex],
      })
    })
    return record
  })
}

/**
 * Is a row entirely empty? Sheets only trims trailing blank rows, so a blank
 * row inside the used range still comes back and would otherwise land as an
 * all-null record.
 */
export function isBlankRow({ row }: { row: unknown[] }): boolean {
  return !row?.some(
    (cell) => cell !== null && cell !== undefined && cell !== '',
  )
}

/**
 * Quote a tab title for A1 notation. Titles with spaces ("Balance History")
 * must be quoted, and a literal apostrophe is escaped by doubling it.
 */
export function a1Range({
  tabTitle,
  startRow,
  endRow,
}: {
  tabTitle: string
  startRow: number
  endRow: number
}): string {
  return `'${tabTitle.replace(/'/g, "''")}'!${startRow}:${endRow}`
}

/** ISO-string max that tolerates nulls on either side. */
export function maxIso(
  a: string | null,
  b: string | null | undefined,
): string | null {
  if (!b) return a ?? null
  if (!a) return b
  return b > a ? b : a
}

/**
 * The floor an incremental run keeps rows at: the watermark minus the lookback
 * window. A hand-maintained sheet rewrites recent rows in place, so a watermark
 * with no lookback would land the first version of a row and never see the
 * correction.
 */
export function incrementalFloor({
  syncToken,
  lookbackDays,
}: {
  syncToken: string | null
  lookbackDays: number
}): string | null {
  if (!syncToken) return null
  // Watermark values are naive (see sheetsSerialToIso), and bare `Date.parse`
  // reads a naive datetime as LOCAL time — pin it to UTC so the floor does not
  // drift with the box's timezone.
  const normalized =
    syncToken.length === 10 ? `${syncToken}T00:00:00Z` : `${syncToken}Z`
  const parsed = Date.parse(normalized.replace(/ZZ$/, 'Z'))
  if (Number.isNaN(parsed)) return null
  return new Date(parsed - lookbackDays * MS_PER_DAY).toISOString().slice(0, 10)
}
