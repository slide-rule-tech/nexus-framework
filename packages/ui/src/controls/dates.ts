/**
 * Calendar-day helpers on `YYYY-MM-DD` strings. A day is never parsed with
 * `new Date(str)`, which reads it as UTC midnight and can land on the day
 * before; the arithmetic runs on UTC fields, so daylight saving never shifts
 * a day.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** A span of days, `YYYY-MM-DD`, both ends inclusive. */
export type DateRange = { from: string; to: string }

/** Whether the string is a real `YYYY-MM-DD` day. */
export function isDay(value: string): boolean {
  const parts = parse(value)
  if (!parts) return false
  const [y, m, d] = parts
  return d <= daysInMonth(y, m)
}

/** Today in local time, as `YYYY-MM-DD`. */
export function today(now: Date = new Date()): string {
  return format(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

/** The day `n` days after `day` (before, for a negative `n`). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = parseOrThrow(day)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return format(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate())
}

/** The same day `n` months later, clamped to the month's last day (Mar 31 − 1 month is Feb 28). */
export function addMonths(day: string, n: number): string {
  const [y, m, d] = parseOrThrow(day)
  const index = y * 12 + (m - 1) + n
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  return format(year, month, Math.min(d, daysInMonth(year, month)))
}

/** The local-midnight `Date` of a day, for a calendar widget. */
export function toLocalDate(day: string): Date {
  const [y, m, d] = parseOrThrow(day)
  return new Date(y, m - 1, d)
}

/** A `Date`'s local calendar day, `YYYY-MM-DD`. */
export function fromLocalDate(date: Date): string {
  return format(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

/** The first day of the day's month. */
export function startOfMonth(day: string): string {
  return `${day.slice(0, 8)}01`
}

/** The last day of the day's month. */
export function endOfMonth(day: string): string {
  const [y, m] = parseOrThrow(day)
  return format(y, m, daysInMonth(y, m))
}

/** One day for people: `Dec 9, 2026`. */
export function formatDate(day: string): string {
  const [y, m, d] = parseOrThrow(day)
  return `${MONTHS[m - 1]} ${d}, ${y}`
}

/** A range for people: `Dec 1, 2026 – Dec 9, 2026`. */
export function formatRange(range: DateRange): string {
  return `${formatDate(range.from)} – ${formatDate(range.to)}`
}

function parse(value: string): [number, number, number] | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const y = Number(match[1])
  const m = Number(match[2])
  const d = Number(match[3])
  if (m < 1 || m > 12 || d < 1) return null
  return [y, m, d]
}

function parseOrThrow(value: string): [number, number, number] {
  const parts = parse(value)
  if (!parts) throw new Error(`Not a YYYY-MM-DD day: ${JSON.stringify(value)}`)
  return parts
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function format(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
