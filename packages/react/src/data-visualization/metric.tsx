import type { SlotValues } from '@nexus/query'
import { Stat, type StatProps } from '@nexus/ui'
import type { ReactNode } from 'react'

import { useQuery } from '../hooks/hooks'
import type { Row } from '../hooks/provider'
import { Inspector } from '../overlays/inspector'

export type MetricProps = Omit<StatProps, 'value' | 'loading' | 'error' | 'label' | 'description'> & {
  /** Text, or a function of the row (say, "Left" or "Over the target"). */
  label: ReactNode | ((row: Row) => ReactNode)
  /** A line under the value: text, or a function of the row, called once it has loaded. */
  description?: ReactNode | ((row: Row) => ReactNode)
  /** A statement returning one row. */
  statement: string
  values?: SlotValues
  /** The column to show. Default: `value`, else the first column. */
  column?: string
  /** Names the block for the app's inspector tabs (comments). */
  id?: string
}

/** A `Stat` fed by a statement: the first row's `value` column, with the query inspector. */
export function Metric({ statement, values, column, id, action, label, description, ...stat }: MetricProps) {
  const { rows, columns, loading, error, inspect } = useQuery(statement, values)
  const key = column ?? (columns.includes('value') ? 'value' : columns[0])
  const raw = key === undefined ? undefined : rows[0]?.[key]
  const value =
    typeof raw === 'number' || typeof raw === 'string' || raw === null ? raw : undefined
  const row = rows[0] ?? {}
  return (
    <Stat
      {...stat}
      label={typeof label === 'function' ? label(row) : label}
      description={typeof description === 'function' ? (loading || error ? undefined : description(row)) : description}
      value={value}
      loading={loading}
      error={error}
      action={
        <span className="flex items-center gap-1">
          {action}
          <Inspector id={id} queries={[inspect]} />
        </span>
      }
    />
  )
}
