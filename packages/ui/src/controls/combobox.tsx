import * as PopoverPrimitive from '@radix-ui/react-popover'
import { Command } from 'cmdk'
import { Check, ChevronsUpDown, SearchIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { cn } from '../cn'

export type Option = {
  value: string
  label: string
  /** A second, muted line: what tells two similar options apart. */
  hint?: string
}

export type ComboboxProps = {
  value: string | null
  options: ReadonlyArray<Option>
  onValueChange: (value: string) => void
  placeholder?: ReactNode
  /** Shows a search box above the list. Default: when there are more than eight options. */
  searchable?: boolean
  emptyMessage?: string
  disabled?: boolean
  loading?: boolean
  /** Classes for the button. */
  className?: string
  /** Classes for the list's panel. */
  contentClassName?: string
}

/** Pick one value from a list, with search for a long one. */
export function Combobox({
  value,
  options,
  onValueChange,
  placeholder = 'Pick…',
  searchable,
  emptyMessage = 'Nothing matches.',
  disabled,
  loading,
  className,
  contentClassName,
}: ComboboxProps) {
  const [open, setOpen] = useState(false)
  const selected = options.find((o) => o.value === value)
  const withSearch = searchable ?? options.length > 8
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          data-block="combobox"
          className={cn(
            'border-input dark:bg-input/30 focus-visible:ring-ring/50 flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-transparent px-3 text-left text-sm shadow-xs outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50',
            className,
          )}
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected ? selected.label : loading ? 'Loading…' : placeholder}
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 opacity-50" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          className={cn(
            'bg-popover text-popover-foreground z-50 w-(--radix-popover-trigger-width) min-w-48 rounded-md border p-0 shadow-md outline-none',
            contentClassName,
          )}
        >
          <Command loop>
            {withSearch && (
              <div className="flex h-9 items-center gap-2 border-b px-3">
                <SearchIcon className="size-4 shrink-0 opacity-50" />
                <Command.Input
                  placeholder="Search…"
                  className="placeholder:text-muted-foreground flex h-9 w-full bg-transparent text-sm outline-none"
                />
              </div>
            )}
            <Command.List className="max-h-72 overflow-x-hidden overflow-y-auto p-1">
              <Command.Empty className="text-muted-foreground py-6 text-center text-sm">{emptyMessage}</Command.Empty>
              {options.map((option) => (
                <Command.Item
                  key={option.value}
                  value={`${option.label} ${option.hint ?? ''} ${option.value}`}
                  onSelect={() => {
                    onValueChange(option.value)
                    setOpen(false)
                  }}
                  className="data-[selected=true]:bg-accent data-[selected=true]:text-accent-foreground flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-none select-none"
                >
                  <Check className={cn('size-3.5 shrink-0', option.value === value ? 'opacity-100' : 'opacity-0')} />
                  <span className="min-w-0">
                    <span className="block truncate">{option.label}</span>
                    {option.hint && <span className="text-muted-foreground block truncate text-xs">{option.hint}</span>}
                  </span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
