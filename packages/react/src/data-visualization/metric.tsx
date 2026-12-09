import type { SlotValues } from '@nexus/query'
import { Stat, type StatProps } from '@nexus/ui'

import { useQuery } from '../hooks/hooks'
import { Inspector } from '../overlays/inspector'

export type MetricProps = Omit<StatProps, 'value' | 'loading' | 'error'> & {
  /** A statement returning one row. */
  statement: string
  values?: SlotValues
  /** The column to show. Default: `value`, else the first column. */
  column?: string
  /** Names the block for the app's inspector tabs (comments). */
  id?: string
}

/** A `Stat` fed by a statement: the first row's `value` column, with the query inspector. */
export function Metric({ statement, values, column, id, action, ...stat }: MetricProps) {
  const { rows, columns, loading, error, inspect } = useQuery(statement, values)
  const key = column ?? (columns.includes('value') ? 'value' : columns[0])
  const raw = key === undefined ? undefined : rows[0]?.[key]
  const value =
    typeof raw === 'number' || typeof raw === 'string' || raw === null ? raw : undefined
  return (
    <Stat
      {...stat}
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
