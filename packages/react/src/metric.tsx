import type { SlotValues } from '@nexus/query'
import { Stat, type StatProps } from '@nexus/ui'

import { useQuery } from './hooks'

export type MetricProps = Omit<StatProps, 'value' | 'loading' | 'error'> & {
  /** A statement returning one row. */
  statement: string
  values?: SlotValues
  /** The column to show. Default: `value`, else the first column. */
  column?: string
}

/** A `Stat` fed by a statement: the first row's `value` column. */
export function Metric({ statement, values, column, ...stat }: MetricProps) {
  const { rows, columns, loading, error } = useQuery(statement, values)
  const key = column ?? (columns.includes('value') ? 'value' : columns[0])
  const raw = key === undefined ? undefined : rows[0]?.[key]
  const value =
    typeof raw === 'number' || typeof raw === 'string' || raw === null ? raw : undefined
  return <Stat {...stat} value={value} loading={loading} error={error} />
}
