/**
 * The arithmetic a chart needs to place what it is given: reading cells as
 * numbers and times, the extent an axis must cover, and the point nearest the
 * pointer. Nothing here aggregates, filters or sorts rows: that is the
 * statement's job.
 */
import { bisector } from 'd3-array'

export type ChartRow = Record<string, unknown>

/** A cell as a number: numbers and numeric strings (Postgres `numeric`); anything else is null. */
export function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * A cell as a time in milliseconds: a Date, epoch milliseconds or a string.
 * A date alone (`2026-12-09`) is that day at local midnight, so it lands on
 * its own day on the axis whatever the viewer's time zone.
 */
export function toTime(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime()
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const day = DAY.exec(value.trim())
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
    const t = Date.parse(value)
    return Number.isNaN(t) ? null : t
  }
  return null
}

/**
 * The span a value axis covers: every value, and everything in `include`
 * (zero by default, so bars and areas stand on it; a target line). Never
 * empty and never zero-width.
 */
export function valueExtent(
  values: Iterable<number | null | undefined>,
  include: ReadonlyArray<number> = [0],
): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (v == null || !Number.isFinite(v)) continue
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  for (const v of include) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1]
  if (lo === hi) return lo > 0 ? [0, lo] : lo < 0 ? [lo, 0] : [0, 1]
  return [lo, hi]
}

const center = bisector((d: number) => d).center

/** The index of the value nearest `x` in `xs`, which runs ascending; -1 when empty. */
export function nearestIndex(xs: ReadonlyArray<number>, x: number): number {
  if (xs.length === 0) return -1
  return center(xs, x)
}

/** Roughly how wide a label is, in pixels, at the axis' text size (12px). */
export function textWidth(text: string): number {
  return Math.ceil(text.length * 6.6)
}
