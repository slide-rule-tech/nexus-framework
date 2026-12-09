import type { SlotValues } from '@nexus/query'
import { Card } from '@nexus/ui'
import type { ReactNode } from 'react'

import { useQuery } from '../hooks/hooks'
import type { Row } from '../hooks/provider'
import { Inspector } from '../overlays/inspector'

export type ChartProps = {
  /** The statement whose rows the chart draws. */
  statement: string
  values?: SlotValues
  /** Draws the rows: a ready chart from `@nexus/ui`, or one of its own built from the chart parts. */
  children: (rows: Array<Row>) => ReactNode
  title?: ReactNode
  description?: ReactNode
  /** Top-right of the card, before the inspector. */
  action?: ReactNode
  /** The placeholder's height while loading, in pixels. Default 320. */
  height?: number
  /** Shown when the statement returns no rows. */
  empty?: ReactNode
  /** Names the block for the app's inspector tabs (comments). */
  id?: string
  className?: string
}

/**
 * A chart fed by a statement: a card with the query inspector that runs the
 * statement and hands the rows to `children`.
 */
export function Chart({
  statement,
  values,
  children,
  title,
  description,
  action,
  height = 320,
  empty = 'Nothing to show yet.',
  id,
  className,
}: ChartProps) {
  const { rows, loading, error, inspect } = useQuery(statement, values)
  return (
    <Card
      title={title}
      description={description}
      className={className}
      action={
        <>
          {action}
          <Inspector id={id} queries={[inspect]} />
        </>
      }
    >
      <div data-block="chart">
        {error ? (
          <p className="text-destructive text-sm">{error}</p>
        ) : loading ? (
          <div className="bg-muted animate-pulse rounded-md" style={{ height }} />
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{empty}</p>
        ) : (
          children(rows)
        )}
      </div>
    </Card>
  )
}
