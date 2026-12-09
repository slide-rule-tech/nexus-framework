import { ChevronLeft, ChevronRight, Download, Loader2, SearchIcon, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Button } from './button'
import { cn } from '../cn'
import type { Option } from './combobox'
import { Popover } from '../overlays/popover'

export type SearchBoxProps = {
  value: string
  onValueChange: (value: string) => void
  placeholder?: string
  className?: string
}

export function SearchBox({ value, onValueChange, placeholder = 'Search…', className }: SearchBoxProps) {
  return (
    <label
      data-block="search-box"
      className={cn(
        'border-input dark:bg-input/30 focus-within:ring-ring/50 flex h-8 w-full max-w-64 items-center gap-2 rounded-md border bg-transparent px-2.5 shadow-xs focus-within:ring-[3px]',
        className,
      )}
    >
      <SearchIcon className="text-muted-foreground size-3.5 shrink-0" />
      <input
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        placeholder={placeholder}
        className="placeholder:text-muted-foreground h-full w-full min-w-0 bg-transparent text-sm outline-none [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onValueChange('')} title="Clear" className="text-muted-foreground hover:text-foreground">
          <X className="size-3.5" />
        </button>
      )}
    </label>
  )
}

export type FilterChipProps = {
  label: ReactNode
  options: ReadonlyArray<Option>
  /** The values picked; none picked means no filter. */
  selected: ReadonlyArray<string>
  onSelectedChange: (values: Array<string>) => void
}

/** A filter on one column: pick any of its values. */
export function FilterChip({ label, options, selected, onSelectedChange }: FilterChipProps) {
  const active = selected.length > 0
  const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label)
  const toggle = (value: string) =>
    onSelectedChange(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value])
  return (
    <span
      data-block="filter-chip"
      className={cn(
        'inline-flex h-8 items-center rounded-md border text-sm shadow-xs',
        active ? 'border-primary/40 bg-primary/5' : 'border-dashed',
      )}
    >
      <Popover
        className="w-56 p-1"
        trigger={
          <button type="button" className="hover:bg-accent inline-flex h-full items-center gap-1 rounded-md px-2.5">
            <span className={cn(!active && 'text-muted-foreground')}>{label}</span>
            {active && (
              <span className="max-w-40 truncate font-medium">
                : {names.length <= 2 ? names.join(', ') : `${names.length} picked`}
              </span>
            )}
          </button>
        }
      >
        <div className="max-h-72 overflow-y-auto">
          {options.map((option) => (
            <label
              key={option.value}
              className="hover:bg-accent flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
            >
              <input
                type="checkbox"
                checked={selected.includes(option.value)}
                onChange={() => toggle(option.value)}
                className="accent-primary size-3.5"
              />
              <span className="truncate">{option.label}</span>
            </label>
          ))}
        </div>
        {active && (
          <button
            type="button"
            onClick={() => onSelectedChange([])}
            className="text-muted-foreground hover:bg-accent hover:text-foreground mt-1 w-full rounded-sm border-t px-2 py-1.5 text-left text-xs"
          >
            Clear
          </button>
        )}
      </Popover>
      {active && (
        <button
          type="button"
          onClick={() => onSelectedChange([])}
          title="Clear"
          className="text-muted-foreground hover:text-foreground pr-2"
        >
          <X className="size-3.5" />
        </button>
      )}
    </span>
  )
}

export type PagerProps = {
  /** Zero-based. */
  page: number
  pageSize: number
  /** Rows under the current search and filters; unknown while counting. */
  total: number | null
  onPageChange: (page: number) => void
}

export function Pager({ page, pageSize, total, onPageChange }: PagerProps) {
  const first = total === 0 ? 0 : page * pageSize + 1
  const last = total === null ? (page + 1) * pageSize : Math.min(total, (page + 1) * pageSize)
  const hasNext = total === null ? false : last < total
  return (
    <div data-block="pager" className="text-muted-foreground flex items-center gap-2 text-sm">
      <span className="tabular-nums">
        {total === null ? '…' : `${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()}`}
      </span>
      <Button variant="ghost" size="icon" disabled={page === 0} onClick={() => onPageChange(page - 1)} title="Previous page">
        <ChevronLeft />
      </Button>
      <Button variant="ghost" size="icon" disabled={!hasNext} onClick={() => onPageChange(page + 1)} title="Next page">
        <ChevronRight />
      </Button>
    </div>
  )
}

export type ExportButtonProps = {
  onExport: () => Promise<void>
  label?: string
  /** What the button downloads, on hover. Default: every row as CSV. */
  title?: string
}

/** Runs `onExport` and shows that it is working. */
export function ExportButton({ onExport, label = 'Export', title = 'Download every row as CSV' }: ExportButtonProps) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      title={error ? `Export failed: ${error}` : title}
      className={cn(error && 'border-destructive text-destructive')}
      onClick={async () => {
        setPending(true)
        setError(null)
        try {
          await onExport()
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught))
        } finally {
          setPending(false)
        }
      }}
    >
      {pending ? <Loader2 className="animate-spin" /> : <Download />}
      {label}
    </Button>
  )
}
