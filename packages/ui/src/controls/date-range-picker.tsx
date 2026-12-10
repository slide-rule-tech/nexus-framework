import { CalendarIcon } from 'lucide-react'
import { useState } from 'react'
import type { DateRange as DayPickerRange } from 'react-day-picker'

import { cn } from '../cn'
import { Popover } from '../overlays/popover'
import { Button } from './button'
import { Calendar } from './calendar'
import {
  addDays,
  addMonths,
  endOfMonth,
  fromLocalDate,
  isDay,
  startOfMonth,
  toLocalDate,
  today,
  type DateRange,
} from './dates'

export type DateRangePreset = {
  key: string
  label: string
  /** The range as of now: called each time, so "Last 7 days" moves with the clock. */
  range: () => DateRange
}

function quarterStart(day: string): string {
  const month = Number(day.slice(5, 7))
  const first = month - ((month - 1) % 3)
  return `${day.slice(0, 4)}-${String(first).padStart(2, '0')}-01`
}

/** The presets beside the calendar, in this order. */
export const defaultDateRangePresets: ReadonlyArray<DateRangePreset> = [
  { key: 'last_7_days', label: 'Last 7 days', range: () => ({ from: addDays(today(), -7), to: today() }) },
  { key: 'last_14_days', label: 'Last 14 days', range: () => ({ from: addDays(today(), -14), to: today() }) },
  { key: 'last_30_days', label: 'Last 30 days', range: () => ({ from: addDays(today(), -30), to: today() }) },
  {
    key: 'last_month',
    label: 'Last month',
    range: () => {
      const day = addMonths(today(), -1)
      return { from: startOfMonth(day), to: endOfMonth(day) }
    },
  },
  { key: 'last_3_months', label: 'Last 3 months', range: () => ({ from: addMonths(today(), -3), to: today() }) },
  { key: 'last_6_months', label: 'Last 6 months', range: () => ({ from: addMonths(today(), -6), to: today() }) },
  { key: 'last_12_months', label: 'Last 12 months', range: () => ({ from: addMonths(today(), -12), to: today() }) },
  {
    key: 'last_year',
    label: 'Last year',
    range: () => {
      const year = Number(today().slice(0, 4)) - 1
      return { from: `${year}-01-01`, to: `${year}-12-31` }
    },
  },
  { key: 'this_month', label: 'This month', range: () => ({ from: startOfMonth(today()), to: today() }) },
  { key: 'this_quarter', label: 'This quarter', range: () => ({ from: quarterStart(today()), to: today() }) },
  { key: 'this_year', label: 'This year', range: () => ({ from: `${today().slice(0, 4)}-01-01`, to: today() }) },
  { key: 'all_time', label: 'All time', range: () => ({ from: '2015-01-01', to: today() }) },
]

export type DateRangePickerProps = {
  /** `YYYY-MM-DD`, both ends inclusive. */
  value: DateRange
  onValueChange: (value: DateRange) => void
  /** The page's own range: when given and the value differs, a Reset button goes back to it. */
  defaultValue?: DateRange
  /** The shortcuts beside the calendar. Default: `defaultDateRangePresets`. */
  presets?: ReadonlyArray<DateRangePreset>
  disabled?: boolean
  /** Classes for the trigger button. */
  className?: string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `Dec 01, 2026`. */
function label(day: string): string {
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(8, 10)}, ${day.slice(0, 4)}`
}

/**
 * Pick a span of days: a preset or two clicks on a two-month calendar, then
 * Apply. The first click always starts a new range and the second ends it
 * (before the start, the two swap), so any start can be picked whatever is
 * selected. Nothing changes until Apply; Cancel or closing leaves the value.
 */
export function DateRangePicker({
  value,
  onValueChange,
  defaultValue,
  presets = defaultDateRangePresets,
  disabled,
  className,
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<DateRange>(value)
  /** After a first click: the start is set and the next click ends the range. */
  const [picking, setPicking] = useState(false)
  const valid = !picking && isDay(draft.from) && isDay(draft.to) && draft.from <= draft.to
  const changed = draft.from !== value.from || draft.to !== value.to
  const custom = defaultValue !== undefined && (value.from !== defaultValue.from || value.to !== defaultValue.to)

  function onOpenChange(next: boolean) {
    if (next) {
      setDraft(value)
      setPicking(false)
    }
    setOpen(next)
  }

  // react-day-picker's own range rule moves whichever end is nearer the
  // click, so with a range selected a later day can never become the start.
  // The clicked day decides here instead: first click starts, second ends.
  function onDayClick(date: Date) {
    const day = fromLocalDate(date)
    if (!picking) {
      setDraft({ from: day, to: day })
      setPicking(true)
      return
    }
    setDraft((d) => (day < d.from ? { from: day, to: d.from } : { from: d.from, to: day }))
    setPicking(false)
  }

  function choosePreset(range: DateRange) {
    setDraft(range)
    setPicking(false)
  }

  function apply() {
    if (!valid) return
    onValueChange(draft)
    setOpen(false)
  }

  return (
    <div className="flex items-center gap-2">
      <Popover
        open={open}
        onOpenChange={onOpenChange}
        align="start"
        className="w-auto p-0"
        trigger={
          <Button
            variant="outline"
            disabled={disabled}
            data-block="date-range-picker"
            aria-label={`Date range: ${label(value.from)} - ${label(value.to)}`}
            className={cn('min-w-[260px] justify-start text-left font-normal', className)}
          >
            <CalendarIcon />
            <span className="truncate">
              {label(value.from)} - {label(value.to)}
            </span>
          </Button>
        }
      >
        <div className="flex flex-col">
          <div className="flex">
            {presets.length > 0 && (
              <div aria-label="Presets" className="w-[120px] shrink-0 space-y-0.5 border-r p-1.5">
                {presets.map((preset) => (
                  <Button
                    key={preset.key}
                    variant="ghost"
                    size="sm"
                    className="h-7 w-full justify-start px-2 text-xs"
                    onClick={() => choosePreset(preset.range())}
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            )}
            <Calendar
              mode="range"
              defaultMonth={isDay(draft.from) ? toLocalDate(draft.from) : undefined}
              selected={
                isDay(draft.from)
                  ? { from: toLocalDate(draft.from), to: !picking && isDay(draft.to) ? toLocalDate(draft.to) : undefined }
                  : undefined
              }
              onSelect={(_range: DayPickerRange | undefined, date: Date) => onDayClick(date)}
              numberOfMonths={2}
            />
          </div>
          <div className="bg-muted/30 flex items-center justify-between border-t p-3">
            <div className="text-muted-foreground text-sm">
              {picking ? `${label(draft.from)} - pick the end date` : valid && `${label(draft.from)} - ${label(draft.to)}`}
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button size="sm" onClick={apply} disabled={!valid || !changed}>
                Apply
              </Button>
            </div>
          </div>
        </div>
      </Popover>
      {custom && (
        <Button variant="ghost" size="sm" onClick={() => onValueChange(defaultValue)}>
          Reset
        </Button>
      )}
    </div>
  )
}
