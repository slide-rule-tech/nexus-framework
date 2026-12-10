import * as PopoverPrimitive from '@radix-ui/react-popover'
import { Command } from 'cmdk'
import { Check, ChevronsUpDown, Minus, SearchIcon, X } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'

import { cn } from '../cn'

export type NestedOption = {
  value: string
  label: string
  /** The chip's text when the whole option is picked ("Garage" for "First floor › Garage"). */
  shortLabel?: string
  /** Indent: 0 for the top level. */
  depth?: number
  /** A group's title: not a value of its own, ticks what is under it. */
  heading?: boolean
  /** The values nested under this option, which ticking it ticks too. */
  descendants?: ReadonlyArray<string>
}

export type MultiComboboxProps = {
  value: ReadonlyArray<string>
  options: ReadonlyArray<NestedOption>
  onValueChange: (value: Array<string>) => void
  /** Shown when nothing is picked. */
  placeholder?: ReactNode
  searchPlaceholder?: string
  emptyMessage?: string
  disabled?: boolean
  className?: string
  /** Classes for the list's panel. */
  contentClassName?: string
}

/**
 * Pick several values from a list that may nest: ticking a group ticks
 * everything under it, a group shows ticked, part-ticked or not, and the
 * chips name a whole group rather than each of its members. The options and
 * their order come from the page (a statement); nothing is fetched here.
 */
export function MultiCombobox({
  value,
  options,
  onValueChange,
  placeholder = 'Pick…',
  searchPlaceholder = 'Search…',
  emptyMessage = 'Nothing matches.',
  disabled,
  className,
  contentClassName,
}: MultiComboboxProps) {
  const [open, setOpen] = useState(false)
  const picked = useMemo(() => new Set(value), [value])
  const covers = (option: NestedOption) => [...(option.heading ? [] : [option.value]), ...(option.descendants ?? [])]
  const stateOf = (option: NestedOption): 'all' | 'some' | 'none' => {
    const covered = covers(option)
    const ticked = covered.filter((v) => picked.has(v)).length
    if (covered.length > 0 && ticked === covered.length) return 'all'
    return ticked > 0 ? 'some' : 'none'
  }
  const toggle = (option: NestedOption) => {
    const covered = covers(option)
    if (stateOf(option) === 'all') {
      const drop = new Set(covered)
      onValueChange(value.filter((v) => !drop.has(v)))
    } else {
      onValueChange([...value, ...covered.filter((v) => !picked.has(v))])
    }
  }
  // A whole group shows as one chip; a value no option lists still shows.
  const chips = useMemo(() => {
    const out: Array<{ key: string; label: string; covers: Array<string> }> = []
    const shown = new Set<string>()
    for (const option of options) {
      const covered = covers(option)
      if (covered.length === 0 || !covered.every((v) => picked.has(v)) || covered.every((v) => shown.has(v))) continue
      for (const v of covered) shown.add(v)
      out.push({ key: option.value, label: option.shortLabel ?? option.label, covers: covered })
    }
    for (const v of value) {
      if (shown.has(v)) continue
      shown.add(v)
      out.push({ key: v, label: v, covers: [v] })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, value, picked])
  const remove = (covered: Array<string>) => {
    const drop = new Set(covered)
    onValueChange(value.filter((v) => !drop.has(v)))
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          data-block="multi-combobox"
          className={cn(
            'border-input dark:bg-input/30 focus-visible:ring-ring/50 flex min-h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-2 py-1 text-left text-sm shadow-xs outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          <span className="flex min-w-0 flex-wrap gap-1">
            {chips.length === 0 && <span className="text-muted-foreground px-1">{placeholder}</span>}
            {chips.map((chip) => (
              <span key={chip.key} className="bg-secondary text-secondary-foreground inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs">
                <span className="max-w-40 truncate">{chip.label}</span>
                <span
                  role="button"
                  tabIndex={-1}
                  title="Remove"
                  // Stop both: the trigger opens on pointer down and on click.
                  onPointerDown={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    remove(chip.covers)
                  }}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                  className="opacity-60 hover:opacity-100"
                >
                  <X className="size-3" />
                </span>
              </span>
            ))}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          className={cn(
            'bg-popover text-popover-foreground z-50 w-(--radix-popover-trigger-width) min-w-56 rounded-md border p-0 shadow-md outline-none',
            contentClassName,
          )}
        >
          <Command loop>
            <div className="flex h-9 items-center gap-2 border-b px-3">
              <SearchIcon className="size-4 shrink-0 opacity-50" />
              <Command.Input
                placeholder={searchPlaceholder}
                className="placeholder:text-muted-foreground flex h-9 w-full bg-transparent text-sm outline-none"
              />
            </div>
            <Command.List className="max-h-80 overflow-x-hidden overflow-y-auto p-1">
              <Command.Empty className="text-muted-foreground py-6 text-center text-sm">{emptyMessage}</Command.Empty>
              {options.map((option) => {
                const state = stateOf(option)
                return (
                  <Command.Item
                    key={`${option.heading ? 'h:' : ''}${option.value}`}
                    value={`${option.label} ${option.value}`}
                    onSelect={() => toggle(option)}
                    style={{ paddingLeft: `${0.5 + (option.depth ?? 0) * 0.875}rem` }}
                    className={cn(
                      'data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground flex cursor-default items-center gap-2 rounded-sm py-1.5 pr-2 text-sm outline-none select-none',
                      option.heading && 'font-medium',
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border',
                        state !== 'none' && 'border-primary bg-primary text-primary-foreground',
                      )}
                    >
                      {state === 'all' ? <Check className="size-3" /> : state === 'some' ? <Minus className="size-3" /> : null}
                    </span>
                    <span className="truncate">{option.label}</span>
                  </Command.Item>
                )
              })}
            </Command.List>
            {value.length > 0 && (
              <button
                type="button"
                onClick={() => onValueChange([])}
                className="text-muted-foreground hover:bg-accent hover:text-foreground w-full border-t px-3 py-1.5 text-left text-xs"
              >
                Clear
              </button>
            )}
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
