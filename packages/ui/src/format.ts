/**
 * Value formatting for every block.
 *
 * Principle: this is UI-only. Queries always return raw values (numbers,
 * ISO strings); React decides how to display them. Add new presets here
 * rather than reaching for `Intl.NumberFormat` in a block or a page.
 */
import {
  differenceInCalendarDays,
  format as formatDate,
  formatDistanceToNow,
  isValid,
  parseISO,
} from 'date-fns'

export type FormatType =
  | 'number'
  | 'int'
  | 'integer'
  | 'currency'
  | 'percent'
  | 'proportion'
  | 'compact'
  | 'duration'
  | 'date'
  | 'datetime'
  | 'datetime_local'
  | 'relative'
  | 'boolean'

type FormatOptions = {
  currency?: string
  minimumFractionDigits?: number
  maximumFractionDigits?: number
  locale?: string
  prefix?: string
  suffix?: string
  /** date-fns format string; overrides the preset's default. */
  dateFormat?: string
  /**
   * Compact (order-of-magnitude) notation: `1.5K`, `2.65M`, `1.2B`.
   * Pairs with `number`, `currency`, and `percent` types — Intl supports
   * all three with `notation: 'compact'`. The standalone `compact` type
   * is unchanged and behaves as before.
   */
  compact?: boolean
  /**
   * Labels for the `boolean` type. Truthy values (`true`, `1`, `'true'`,
   * `'t'`, `'yes'`) render `trueLabel`; falsy non-null values render
   * `falseLabel`. Defaults: `'Yes'` / `'No'`. Pass `falseLabel: ''` to show
   * nothing for false (null/undefined already render blank upstream).
   */
  trueLabel?: string
  falseLabel?: string
}

export type FormatSpec = FormatType | ({ type: FormatType } & FormatOptions)

const DEFAULT_LOCALE = 'en-US'
const DEFAULT_CURRENCY = 'USD'

function isFormatSpecObject(
  spec: FormatSpec,
): spec is { type: FormatType } & FormatOptions {
  return typeof spec === 'object' && spec !== null
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return value
  if (typeof value === 'string') {
    const parsed = parseISO(value)
    if (!Number.isNaN(parsed.getTime())) return parsed
    const fallback = new Date(value)
    if (!Number.isNaN(fallback.getTime())) return fallback
    return null
  }
  if (typeof value === 'number') {
    const d = new Date(value)
    if (!Number.isNaN(d.getTime())) return d
  }
  return null
}

/**
 * Coerce a warehouse value to a boolean. Handles JS booleans, 0/1, and the
 * string forms warehouses return (`'true'`/`'false'`, `'t'`/`'f'`, `'1'`/`'0'`,
 * `'yes'`/`'no'`). Returns null for anything unrecognized so the caller can
 * fall back to raw coercion.
 */
function toBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase()
    if (['true', 't', '1', 'yes', 'y'].includes(v)) return true
    if (['false', 'f', '0', 'no', 'n', ''].includes(v)) return false
  }
  return null
}

/**
 * Build an `Intl.NumberFormat` that can't throw on an inverted fraction-digit
 * range. `Intl` throws `RangeError: maximumFractionDigits value is out of
 * range` whenever the resolved `minimumFractionDigits` exceeds the resolved
 * `maximumFractionDigits` — which happens easily when a caller lowers only
 * `maximumFractionDigits` below a type's default minimum (e.g. currency
 * defaults the minimum to 2, so `maximumFractionDigits: 1` alone inverts the
 * range). That RangeError bubbles up and crashes the whole artifact. Clamp the
 * minimum down to the maximum so formatting degrades gracefully instead.
 *
 * Every numeric branch below goes through this, so the guard is global: no
 * artifact's format spec can take the page down via fraction digits.
 */
function safeNumberFormat(
  locale: string,
  options: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const { minimumFractionDigits: min, maximumFractionDigits: max } = options
  if (typeof min === 'number' && typeof max === 'number' && min > max) {
    options = { ...options, minimumFractionDigits: max }
  }
  return new Intl.NumberFormat(locale, options)
}

function formatNumber({
  value,
  type,
  opts,
}: {
  value: number
  type: FormatType
  opts: FormatOptions
}): string {
  const locale = opts.locale ?? DEFAULT_LOCALE

  switch (type) {
    case 'int':
    case 'integer':
      return safeNumberFormat(locale, {
        maximumFractionDigits: 0,
        minimumFractionDigits: 0,
        ...(opts.minimumFractionDigits != null && {
          minimumFractionDigits: opts.minimumFractionDigits,
        }),
        ...(opts.maximumFractionDigits != null && {
          maximumFractionDigits: opts.maximumFractionDigits,
        }),
      }).format(value)

    case 'currency':
      return safeNumberFormat(locale, {
        style: 'currency',
        currency: opts.currency ?? DEFAULT_CURRENCY,
        minimumFractionDigits: opts.minimumFractionDigits ?? 2,
        maximumFractionDigits: opts.maximumFractionDigits ?? 2,
        ...(opts.compact && { notation: 'compact' }),
      }).format(value)

    case 'percent':
      // Existing convention: input is already 0–100.
      return safeNumberFormat(locale, {
        style: 'percent',
        minimumFractionDigits: opts.minimumFractionDigits ?? 1,
        maximumFractionDigits: opts.maximumFractionDigits ?? 1,
        ...(opts.compact && { notation: 'compact' }),
      }).format(value / 100)

    case 'proportion':
      // Input is 0–1 (e.g., 0.9533 → 95.33%).
      return safeNumberFormat(locale, {
        style: 'percent',
        minimumFractionDigits: opts.minimumFractionDigits ?? 2,
        maximumFractionDigits: opts.maximumFractionDigits ?? 2,
      }).format(value)

    case 'compact':
      return safeNumberFormat(locale, {
        notation: 'compact',
        maximumFractionDigits: opts.maximumFractionDigits ?? 1,
        ...(opts.minimumFractionDigits != null && {
          minimumFractionDigits: opts.minimumFractionDigits,
        }),
      }).format(value)

    /**
     * Seconds in, days/hours/minutes out: `3d 4h 12m`, `4h 20m`, `20m 5s`.
     *
     * Units below the leading one are kept rather than truncated so two
     * durations in the same row stay comparable — `0d 4h 20m` and `3d 0h 5m`
     * both read at a glance. Seconds only appear under a minute, where they
     * are the only thing left to say.
     */
    case 'duration': {
      const days = Math.floor(value / 86400)
      const hours = Math.floor((value % 86400) / 3600)
      const mins = Math.floor((value % 3600) / 60)
      const secs = Math.floor(value % 60)
      if (days > 0) return `${days}d ${hours}h ${mins}m`
      if (hours > 0) return `${hours}h ${mins}m`
      if (mins > 0) return `${mins}m ${secs}s`
      return `${secs}s`
    }

    case 'number':
    default:
      return safeNumberFormat(locale, {
        ...(opts.minimumFractionDigits != null && {
          minimumFractionDigits: opts.minimumFractionDigits,
        }),
        ...(opts.maximumFractionDigits != null && {
          maximumFractionDigits: opts.maximumFractionDigits,
        }),
        ...(opts.compact && { notation: 'compact' }),
      }).format(value)
  }
}

function formatTemporal({
  value,
  type,
  opts,
}: {
  value: unknown
  type: 'date' | 'datetime' | 'datetime_local' | 'relative'
  opts: FormatOptions
}): string {
  const date = toDate(value)
  if (!date) return ''

  if (opts.dateFormat) {
    return formatDate(date, opts.dateFormat)
  }

  switch (type) {
    case 'date':
      return formatDate(date, 'yyyy-MM-dd')
    case 'datetime':
      return formatDate(date, 'yyyy-MM-dd HH:mm')
    case 'datetime_local':
      return formatDate(date, 'MMM d, yyyy h:mm a')
    case 'relative':
      return formatDistanceToNow(date, { addSuffix: true })
  }
}

const TEMPORAL_TYPES = new Set<FormatType>([
  'date',
  'datetime',
  'datetime_local',
  'relative',
])

/**
 * Whether a format spec asks for a date/time rendering.
 *
 * Callers that special-case numeric values (metric-card) need this to know a
 * string value still has to go through formatValue — warehouses return
 * timestamps as ISO strings, and without the check they render raw.
 */
export function isTemporalFormat(format: FormatSpec): boolean {
  const type = isFormatSpecObject(format) ? format.type : format
  return TEMPORAL_TYPES.has(type)
}

/**
 * Format a value using a preset name or a spec object. Numbers and
 * date/timestamp strings are both accepted; the preset decides the
 * interpretation. Affixes are skipped for currency / percent /
 * proportion (they have their own symbols).
 */
export function formatValue({
  value,
  format = 'number',
  prefix = '',
  suffix = '',
}: {
  value: number | string | Date
  format?: FormatSpec
  prefix?: string
  suffix?: string
}): string {
  const spec = isFormatSpecObject(format)
    ? format
    : ({ type: format } as { type: FormatType } & FormatOptions)
  const type = spec.type
  const opts: FormatOptions = {
    prefix,
    suffix,
    ...spec,
  }

  if (TEMPORAL_TYPES.has(type)) {
    return formatTemporal({
      value,
      type: type as 'date' | 'datetime' | 'datetime_local' | 'relative',
      opts,
    })
  }

  if (type === 'boolean') {
    const bool = toBoolean(value)
    if (bool == null) return String(value)
    return bool ? (opts.trueLabel ?? 'Yes') : (opts.falseLabel ?? 'No')
  }

  const num = typeof value === 'number' ? value : Number(value)
  if (Number.isNaN(num)) return ''
  const formatted = formatNumber({ value: num, type, opts })

  const skipAffix =
    type === 'currency' || type === 'percent' || type === 'proportion'
  return skipAffix
    ? formatted
    : `${opts.prefix ?? ''}${formatted}${opts.suffix ?? ''}`
}

/**
 * A calendar date as a person would say it: "Today", "Yesterday",
 * "Last Wednesday", "Thursday", "Sep 28", "Sep 28, 2025".
 *
 * Built on date-fns (already a dependency) rather than its `formatRelative`,
 * which always appends a time — "last Wednesday at 12:00 AM" — and that time
 * is noise on a date-only value, and wrong: a BigQuery DATE parsed as a
 * timestamp lands at UTC midnight.
 *
 * DAY GRANULARITY, NOT ELAPSED HOURS. `differenceInCalendarDays` counts
 * boundaries crossed, so 11pm last night reads "Yesterday" rather than
 * "Today" the way a 23-hour elapsed check would.
 *
 * Weekday naming only reaches back/forward six days. At seven you would be
 * saying "last Thursday" on a Thursday, which is ambiguous with this
 * Thursday, so it falls through to an absolute date. The year is shown only
 * when it isn't the current one.
 */
export function formatRelativeDay({
  value,
  now = new Date(),
}: {
  value: unknown
  now?: Date
}): string {
  if (value === null || value === undefined || value === '') return ''

  // BigQuery DATE columns arrive as 'YYYY-MM-DD'. Parsing that with `new Date`
  // treats it as UTC midnight and can shift a day in a negative-offset zone
  // (which Austin always is), so build a LOCAL date from the parts instead.
  let date: Date
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.split('-').map(Number)
    date = new Date(y, m - 1, d)
  } else {
    date = value instanceof Date ? value : new Date(String(value))
  }
  if (!isValid(date)) return String(value)

  const diff = differenceInCalendarDays(date, now)
  if (diff === 0) return 'Today'
  if (diff === -1) return 'Yesterday'
  if (diff === 1) return 'Tomorrow'
  if (diff < 0 && diff >= -6) return `Last ${formatDate(date, 'EEEE')}`
  if (diff > 0 && diff <= 6) return formatDate(date, 'EEEE')

  return formatDate(
    date,
    date.getFullYear() === now.getFullYear() ? 'MMM d' : 'MMM d, yyyy',
  )
}
