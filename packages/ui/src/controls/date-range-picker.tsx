import { CalendarIcon } from 'lucide-react'
import { useId, useState, type FormEvent } from 'react'

import { cn } from '../cn'
import { Popover } from '../overlays/popover'
import { Button } from './button'
import { addDays, addMonths, formatRange, isDay, today, type DateRange } from './dates'

export type DateRangePreset = {
  key: string
  label: string
  /** The range as of now: called each time, so "Last 7 days" moves with the clock. */
  range: () => DateRange
}

/** Last 7 days, Last 30 days, Last 3 months, This year, Last year, All time. */
export const defaultDateRangePresets: ReadonlyArray<DateRangePreset> = [
  { key: 'last-7-days', label: 'Last 7 days', range: () => ({ from: addDays(today(), -6), to: today() }) },
  { key: 'last-30-days', label: 'Last 30 days', range: () => ({ from: addDays(today(), -29), to: today() }) },
  { key: 'last-3-months', label: 'Last 3 months', range: () => ({ from: addMonths(today(), -3), to: today() }) },
  { key: 'this-year', label: 'This year', range: () => ({ from: `${today().slice(0, 4)}-01-01`, to: today() }) },
  {
    key: 'last-year',
    label: 'Last year',
    range: () => {
      const year = Number(today().slice(0, 4)) - 1
      return { from: `${year}-01-01`, to: `${year}-12-31` }
    },
  },
  { key: 'all-time', label: 'All time', range: () => ({ from: '2000-01-01', to: today() }) },
]

export type DateRangePickerProps = {
  /** `YYYY-MM-DD`, both ends inclusive. */
  value: DateRange
  onValueChange: (value: DateRange) => void
  /** The shortcuts beside the fields. Default: `defaultDateRangePresets`. */
  presets?: ReadonlyArray<DateRangePreset>
  disabled?: boolean
  /** Classes for the trigger button. */
  className?: string
}

/** Pick a span of days: a preset, or two dates and Apply. */
export function DateRangePicker({
  value,
  onValueChange,
  presets = defaultDateRangePresets,
  disabled,
  className,
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DateRange>(value)
  const id = useId()
  const current = presets.find((preset) => sameRange(preset.range(), value))
  const valid = isDay(draft.from) && isDay(draft.to) && draft.from <= draft.to

  function onOpenChange(next: boolean) {
    if (next) setDraft(value)
    setOpen(next)
  }

  function choose(range: DateRange) {
    onValueChange(range)
    setOpen(false)
  }

  function apply(event: FormEvent) {
    event.preventDefault()
    if (valid) choose(draft)
  }

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      className="w-auto p-0"
      trigger={
        <Button
          variant="outline"
          disabled={disabled}
          data-block="date-range-picker"
          aria-label={`Date range: ${formatRange(value)}`}
          className={cn('justify-start font-normal', className)}
        >
          <CalendarIcon className="text-muted-foreground" />
          <span className="truncate">{current ? current.label : formatRange(value)}</span>
        </Button>
      }
    >
      <div className="flex flex-col sm:flex-row">
        {presets.length > 0 && (
          <ul aria-label="Presets" className="flex flex-col gap-0.5 border-b p-2 sm:w-40 sm:border-r sm:border-b-0">
            {presets.map((preset) => (
              <li key={preset.key}>
                <button
                  type="button"
                  aria-current={preset === current ? 'true' : undefined}
                  onClick={() => choose(preset.range())}
                  className={cn(
                    'hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring/50 w-full rounded-sm px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-[3px]',
                    preset === current && 'bg-accent text-accent-foreground font-medium',
                  )}
                >
                  {preset.label}
                </button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={apply} className="flex flex-col gap-3 p-3">
          <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
            <label htmlFor={`${id}-from`} className="text-muted-foreground">
              From
            </label>
            <DayInput
              id={`${id}-from`}
              value={draft.from}
              max={isDay(draft.to) ? draft.to : undefined}
              onChange={(from) => setDraft((d) => ({ ...d, from }))}
            />
            <label htmlFor={`${id}-to`} className="text-muted-foreground">
              To
            </label>
            <DayInput
              id={`${id}-to`}
              value={draft.to}
              min={isDay(draft.from) ? draft.from : undefined}
              onChange={(to) => setDraft((d) => ({ ...d, to }))}
            />
          </div>
          {!valid && (
            <p role="alert" className="text-destructive text-xs">
              {isDay(draft.from) && isDay(draft.to) ? 'The start is after the end.' : 'Enter both dates.'}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={!valid}>
              Apply
            </Button>
          </div>
        </form>
      </div>
    </Popover>
  )
}

function DayInput({
  id,
  value,
  min,
  max,
  onChange,
}: {
  id: string
  value: string
  min?: string
  max?: string
  onChange: (value: string) => void
}) {
  return (
    <input
      id={id}
      type="date"
      value={value}
      min={min}
      max={max}
      onChange={(event) => onChange(event.target.value)}
      className="border-input dark:bg-input/30 focus-visible:border-ring focus-visible:ring-ring/50 h-8 rounded-md border bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:ring-[3px] dark:[color-scheme:dark]"
    />
  )
}

function sameRange(a: DateRange, b: DateRange): boolean {
  return a.from === b.from && a.to === b.to
}
