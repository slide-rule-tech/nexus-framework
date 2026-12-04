/**
 * Tiller's view of the shared Google Sheets parsing helpers.
 *
 * The rules themselves — serial → ISO dates, header normalization, A1 ranges,
 * the watermark floor — are not Tiller-specific and now live in
 * `../google_sheets/sheet.ts`, where the generic Sheets source uses them too.
 * One copy: the serial/date handling in particular was expensive to get right
 * (a trailing `Z` silently nulled every date in BigQuery on the first real
 * sync) and must not drift between the two sources.
 *
 * What stays here is the one thing that IS Tiller-specific: which columns hold
 * dates. The generic source asks the spreadsheet, through the cell formats the
 * Sheets API reports. Tiller's four tabs are known, so it answers by column
 * NAME and keeps doing so — same behaviour, same tables.
 */

import {
  rowsToRecords as sheetRowsToRecords,
  type SheetRecord,
} from '../google_sheets/sheet'

export {
  a1Range,
  incrementalFloor,
  isBlankRow,
  maxIso,
  normalizeHeader,
  normalizeHeaderRow,
  sheetsSerialToIso,
} from '../google_sheets/sheet'

/**
 * Headers whose values are dates rather than plain numbers. We ask Sheets for
 * UNFORMATTED_VALUE so money arrives as a number instead of the string
 * "-$4.54" (the exact type-coercion mess the one-time archive load hit), but
 * that also makes every date a bare serial — so the date columns get converted
 * back here, by NAME.
 *
 * Matches Tiller's `Date`, `Date Added`, `Categorized Date`, `Month`, `Week`.
 * `Check Number` and friends don't match, so they stay numeric.
 */
const DATE_HEADER_PATTERN = /(^|_)(date|month|week)(_|$)/

export type TillerRecord = SheetRecord

/**
 * Map raw `values.get` rows onto records keyed by the normalized header, with
 * Tiller's by-name date columns.
 */
export function rowsToRecords({
  headers,
  rows,
  firstRowNumber,
  tabTitle,
}: {
  headers: string[]
  rows: unknown[][]
  firstRowNumber: number
  tabTitle: string
}): TillerRecord[] {
  return sheetRowsToRecords({
    headers,
    rows,
    firstRowNumber,
    tabTitle,
    dateColumns: headers.filter((header) => DATE_HEADER_PATTERN.test(header)),
  })
}
