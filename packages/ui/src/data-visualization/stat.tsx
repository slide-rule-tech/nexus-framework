import type { ReactNode } from 'react'

import { cn } from '../cn'
import { formatValue, type FormatSpec } from '../format'

export type StatProps = {
  label: ReactNode
  /** The raw value. Null or undefined shows an em dash. */
  value: number | string | null | undefined
  /** A preset (`currency`, `compact`, `percent`, …) or a function of the value. */
  format?: FormatSpec | ((value: number | string) => ReactNode)
  /** A line under the value. */
  description?: ReactNode
  /** Shows a placeholder instead of the value. */
  loading?: boolean
  /** Shows the message instead of the value. */
  error?: string | null
  /** Top-right of the card, beside the label: an icon or a small control. */
  action?: ReactNode
  className?: string
  /** Classes for the value, or a function of it (say, red when negative). */
  valueClassName?: string | ((value: number | string | null | undefined) => string)
}

/**
 * One figure with its label: a card that renders what it is given. It does
 * no fetching; `Metric` in `@nexus/react` is the same card fed by a query.
 */
export function Stat({
  label,
  value,
  format = 'number',
  description,
  loading = false,
  error = null,
  action,
  className,
  valueClassName,
}: StatProps) {
  return (
    <div
      data-block="stat"
      className={cn(
        'bg-card text-card-foreground flex flex-col gap-2 overflow-hidden rounded-xl border px-6 py-5 shadow-sm',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground text-sm font-medium">{label}</span>
        {action}
      </div>
      {loading ? (
        <div aria-busy="true" className="space-y-2">
          <div className="bg-muted h-8 w-24 animate-pulse rounded" />
          {description != null && <div className="bg-muted h-3 w-32 animate-pulse rounded" />}
        </div>
      ) : error ? (
        <div role="alert">
          <p className="text-destructive text-sm">Failed to load</p>
          <p className="text-muted-foreground mt-1 max-w-md truncate text-xs" title={error}>
            {error}
          </p>
        </div>
      ) : (
        <div>
          <div
            className={cn(
              'text-2xl font-bold tabular-nums',
              typeof valueClassName === 'function' ? valueClassName(value) : valueClassName,
            )}
          >
            {renderValue(value, format)}
          </div>
          {description != null && (
            <p className="text-muted-foreground mt-1 text-xs">{description}</p>
          )}
        </div>
      )}
    </div>
  )
}

function renderValue(
  value: number | string | null | undefined,
  format: NonNullable<StatProps['format']>,
): ReactNode {
  if (value === null || value === undefined || value === '') return '—'
  if (typeof format === 'function') return format(value)
  return formatValue({ value, format })
}
