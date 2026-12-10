import { ChevronDown, ChevronRight } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '../cn'

export type TreeRow = {
  key: string
  label: ReactNode
  /** 0 for a top-level row. */
  depth: number
  /** The keys of this row's ancestors, nearest last; a row shows only when every one is expanded. */
  ancestors: ReadonlyArray<string>
  hasChildren?: boolean
  /** Muted text after the label (a kind). */
  hint?: ReactNode
  /** At the row's right end (a count, a badge). */
  trailing?: ReactNode
}

export type TreeProps = {
  /** In display order, parents before their children (a statement's pre-order). */
  rows: ReadonlyArray<TreeRow>
  expanded: ReadonlySet<string>
  onToggle: (key: string) => void
  selected?: string | null
  onSelect?: (key: string) => void
  className?: string
}

/**
 * A tree drawn from flat rows in order. The page's statement gives the order,
 * the depth and each row's ancestors; the tree only hides what sits under a
 * collapsed row.
 */
export function Tree({ rows, expanded, onToggle, selected, onSelect, className }: TreeProps) {
  const visible = rows.filter((row) => row.ancestors.every((key) => expanded.has(key)))
  return (
    <ul data-block="tree" role="tree" className={cn('text-sm', className)}>
      {visible.map((row) => {
        const open = expanded.has(row.key)
        return (
          <li
            key={row.key}
            role="treeitem"
            aria-expanded={row.hasChildren ? open : undefined}
            aria-selected={row.key === selected}
            className={cn(
              'hover:bg-accent flex items-center gap-1 rounded-sm py-1 pr-2',
              row.key === selected && 'bg-accent font-medium',
            )}
            style={{ paddingLeft: `${0.25 + row.depth * 1}rem` }}
          >
            {row.hasChildren ? (
              <button
                type="button"
                onClick={() => onToggle(row.key)}
                title={open ? 'Collapse' : 'Expand'}
                className="text-muted-foreground hover:text-foreground"
              >
                {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
              </button>
            ) : (
              <span className="size-3.5 shrink-0" />
            )}
            <button type="button" onClick={() => onSelect?.(row.key)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
              <span className="truncate">{row.label}</span>
              {row.hint && <span className="text-muted-foreground shrink-0 text-xs">{row.hint}</span>}
            </button>
            {row.trailing}
          </li>
        )
      })}
    </ul>
  )
}
