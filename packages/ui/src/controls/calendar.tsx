import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { useEffect, useRef, type ComponentProps } from 'react'
import { DayButton, DayPicker, getDefaultClassNames } from 'react-day-picker'

import { cn } from '../cn'
import { buttonClass } from './button'

export type CalendarProps = ComponentProps<typeof DayPicker>

/**
 * A month grid on react-day-picker, styled like the rest of the blocks. Pass
 * DayPicker's own props (`mode="range"`, `selected`, `onSelect`,
 * `numberOfMonths`); `DateRangePicker` is the usual way in.
 */
export function Calendar({ className, classNames, showOutsideDays = true, components, ...props }: CalendarProps) {
  const base = getDefaultClassNames()
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      className={cn('bg-background group/calendar p-3 [--cell-size:--spacing(8)] [[data-block=popover]_&]:bg-transparent', className)}
      classNames={{
        root: cn('w-fit', base.root),
        months: cn('relative flex flex-col gap-4 md:flex-row', base.months),
        month: cn('flex w-full flex-col gap-4', base.month),
        nav: cn('absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1', base.nav),
        button_previous: cn(buttonClass({ variant: 'ghost', size: 'icon' }), 'size-(--cell-size) p-0 select-none aria-disabled:opacity-50', base.button_previous),
        button_next: cn(buttonClass({ variant: 'ghost', size: 'icon' }), 'size-(--cell-size) p-0 select-none aria-disabled:opacity-50', base.button_next),
        month_caption: cn('flex h-(--cell-size) w-full items-center justify-center px-(--cell-size)', base.month_caption),
        caption_label: cn('text-sm font-medium select-none', base.caption_label),
        table: 'w-full border-collapse',
        weekdays: cn('flex', base.weekdays),
        weekday: cn('text-muted-foreground flex-1 rounded-md text-[0.8rem] font-normal select-none', base.weekday),
        week: cn('mt-2 flex w-full', base.week),
        day: cn(
          'group/day relative aspect-square h-full w-full p-0 text-center select-none [&:first-child[data-selected=true]_button]:rounded-l-md [&:last-child[data-selected=true]_button]:rounded-r-md',
          base.day,
        ),
        range_start: cn('bg-accent rounded-l-md', base.range_start),
        range_middle: cn('rounded-none', base.range_middle),
        range_end: cn('bg-accent rounded-r-md', base.range_end),
        today: cn('bg-accent text-accent-foreground rounded-md data-[selected=true]:rounded-none', base.today),
        outside: cn('text-muted-foreground aria-selected:text-muted-foreground', base.outside),
        disabled: cn('text-muted-foreground opacity-50', base.disabled),
        hidden: cn('invisible', base.hidden),
        ...classNames,
      }}
      components={{
        Root: ({ className: rootClass, rootRef, ...rest }) => <div data-block="calendar" ref={rootRef} className={rootClass} {...rest} />,
        Chevron: ({ className: chevronClass, orientation, ...rest }) =>
          orientation === 'left' ? (
            <ChevronLeftIcon className={cn('size-4', chevronClass)} {...rest} />
          ) : orientation === 'right' ? (
            <ChevronRightIcon className={cn('size-4', chevronClass)} {...rest} />
          ) : (
            <ChevronDownIcon className={cn('size-4', chevronClass)} {...rest} />
          ),
        DayButton: CalendarDay,
        ...components,
      }}
      {...props}
    />
  )
}

function CalendarDay({ className, day, modifiers, ...props }: ComponentProps<typeof DayButton>) {
  const base = getDefaultClassNames()
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (modifiers.focused) ref.current?.focus()
  }, [modifiers.focused])
  return (
    <button
      ref={ref}
      type="button"
      data-day={day.date.toLocaleDateString()}
      data-selected-single={modifiers.selected && !modifiers.range_start && !modifiers.range_end && !modifiers.range_middle}
      data-range-start={modifiers.range_start}
      data-range-end={modifiers.range_end}
      data-range-middle={modifiers.range_middle}
      className={cn(
        buttonClass({ variant: 'ghost', size: 'icon' }),
        'data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-ring/50 dark:hover:text-accent-foreground flex aspect-square size-auto w-full min-w-(--cell-size) flex-col gap-1 leading-none font-normal group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:ring-[3px] data-[range-end=true]:rounded-md data-[range-end=true]:rounded-r-md data-[range-middle=true]:rounded-none data-[range-start=true]:rounded-md data-[range-start=true]:rounded-l-md',
        base.day,
        className,
      )}
      {...props}
    />
  )
}
