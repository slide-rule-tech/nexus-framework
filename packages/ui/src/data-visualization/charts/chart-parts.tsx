/**
 * The parts every chart is drawn from: the frame, axes, grid, reference
 * lines, the crosshair and its points, the tooltip and the legend. The ready
 * charts (`TimeSeriesChart`, `BarChart`) are built from them, and so can a
 * one-off chart: put the parts in an `<svg>` and place them with d3 scales.
 *
 * Styling: every part has default Tailwind classes, takes extra classes
 * (`classNames` on a ready chart, `className` on a part) and carries
 * `data-chart-part="<part>"`, so a stylesheet can reach it. A series' color
 * is the CSS variable `--series-color`, set where the series is drawn and
 * read by its marks, its legend swatch and its tooltip row.
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react'

import { cn } from '../../cn'
import { formatValue, type FormatSpec } from '../../format'

export type ChartPart =
  | 'frame'
  | 'grid'
  | 'axis'
  | 'tick'
  | 'mark'
  | 'band'
  | 'bar'
  | 'reference'
  | 'crosshair'
  | 'highlight'
  | 'point'
  | 'tooltip'
  | 'legend'

/** Extra classes for each part of a chart. */
export type ChartClassNames = Partial<Record<ChartPart, string>>

/** One series: a result column and how it is labelled and colored. */
export type ChartSeries = {
  /** The result column. */
  key: string
  label: ReactNode
  /** Any CSS color. Default: the theme's `--chart-1` … `--chart-5`, in turn. */
  color?: string
  /** Classes for this series' marks. */
  className?: string
}

/** A number as an axis or tooltip shows it: a preset or a function. */
export type ValueFormat = FormatSpec | ((value: number) => string)

export type Margin = { top: number; right: number; bottom: number; left: number }

export function seriesColor(series: { color?: string }, index: number): string {
  return series.color ?? `var(--chart-${(index % 5) + 1})`
}

/** Sets `--series-color` for what is inside. */
export function seriesStyle(color: string): CSSProperties {
  return { ['--series-color' as string]: color } as CSSProperties
}

export function formatNumber(value: number | null | undefined, format: ValueFormat = 'number'): string {
  if (value == null) return '—'
  if (typeof format === 'function') return format(value)
  return String(formatValue({ value, format }))
}

/**
 * What the pointer is over, for a chart's hover: set on move and on a tap,
 * cleared when a mouse leaves or a tap lands outside `root`, and when the
 * rows change (an index into old rows would point at the wrong one).
 */
export function useChartHover<T>(root: RefObject<HTMLElement | null>, rows: unknown) {
  const [hover, setHover] = useState<T | null>(null)
  useEffect(() => setHover(null), [rows])
  useEffect(() => {
    if (hover == null) return
    const away = (event: globalThis.PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setHover(null)
    }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [hover, root])
  /** Handlers for the element that catches the pointer, given how to read it. */
  const bind = (read: (event: PointerEvent<SVGElement>) => T | null) => ({
    onPointerMove: (event: PointerEvent<SVGElement>) => setHover(read(event)),
    onPointerDown: (event: PointerEvent<SVGElement>) => setHover(read(event)),
    // A touch "leaves" as soon as the finger lifts: keep the tooltip until
    // a tap lands elsewhere.
    onPointerLeave: (event: PointerEvent<SVGElement>) => {
      if (event.pointerType === 'mouse') setHover(null)
    },
    style: { touchAction: 'pan-y' } as CSSProperties,
  })
  return { hover, bind }
}

/** "Dec 9, 2026". */
export function formatDay(time: number): string {
  return new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Tick labels for a time axis: "Dec 9" within one year, "Dec 9, 26" when the
 * axis crosses into another, "Dec 26" over more than about a year.
 */
export function timeTickFormat([from, to]: [number, number]): (time: number) => string {
  const long = to - from > 330 * 86_400_000
  const crosses = new Date(from).getFullYear() !== new Date(to).getFullYear()
  const options: Intl.DateTimeFormatOptions = long
    ? { month: 'short', year: '2-digit' }
    : crosses
      ? { month: 'short', day: 'numeric', year: '2-digit' }
      : { month: 'short', day: 'numeric' }
  return (time) => new Date(time).toLocaleDateString('en-US', options)
}

/** Measures its width and draws `children` once it has one. Fixed height. */
export function ChartFrame({
  height,
  label,
  className,
  children,
}: {
  height: number
  /** What the chart shows, for screen readers. */
  label?: string
  className?: string
  children: (width: number) => ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => setWidth(Math.floor(element.getBoundingClientRect().width))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={ref}
      data-chart-part="frame"
      role="img"
      aria-label={label}
      className={cn('relative w-full select-none', className)}
      style={{ height }}
    >
      {width > 0 ? children(width) : null}
    </div>
  )
}

export type Tick = { at: number; label: string }

/** An axis along the bottom: a rule at `y` from `x0` to `x1`, labels centered on each tick. */
export function AxisBottom({
  ticks,
  y,
  x0,
  x1,
  className,
  tickClassName,
}: {
  ticks: ReadonlyArray<Tick>
  y: number
  x0: number
  x1: number
  className?: string
  tickClassName?: string
}) {
  return (
    <g data-chart-part="axis" data-axis="bottom" className={cn('text-muted-foreground', className)}>
      <line x1={x0} x2={x1} y1={y} y2={y} className="stroke-border" />
      {ticks.map((tick) => (
        <text
          key={tick.at}
          data-chart-part="tick"
          x={tick.at}
          y={y + 16}
          textAnchor="middle"
          className={cn('fill-current text-xs', tickClassName)}
        >
          {tick.label}
        </text>
      ))}
    </g>
  )
}

/** An axis down the left: labels right-aligned at `x`, centered on each tick. */
export function AxisLeft({
  ticks,
  x,
  className,
  tickClassName,
}: {
  ticks: ReadonlyArray<Tick>
  x: number
  className?: string
  tickClassName?: string
}) {
  return (
    <g data-chart-part="axis" data-axis="left" className={cn('text-muted-foreground', className)}>
      {ticks.map((tick) => (
        <text
          key={tick.at}
          data-chart-part="tick"
          x={x - 8}
          y={tick.at}
          dy="0.32em"
          textAnchor="end"
          className={cn('fill-current text-xs', tickClassName)}
        >
          {tick.label}
        </text>
      ))}
    </g>
  )
}

/** Grid lines: across at each `y` (horizontal) or down at each `x` (vertical). */
export function Grid({
  orientation,
  at,
  from,
  to,
  className,
}: {
  orientation: 'horizontal' | 'vertical'
  at: ReadonlyArray<number>
  /** Where each line starts and ends, across the other axis. */
  from: number
  to: number
  className?: string
}) {
  return (
    <g data-chart-part="grid" className={cn('stroke-border [stroke-dasharray:3_3]', className)}>
      {at.map((p) =>
        orientation === 'horizontal' ? (
          <line key={p} x1={from} x2={to} y1={p} y2={p} />
        ) : (
          <line key={p} x1={p} x2={p} y1={from} y2={to} />
        ),
      )}
    </g>
  )
}

/** A value to mark across the plot, such as a target. */
export type Reference = {
  value: number
  label?: string
  /** Default: the destructive color, dashed. `text-*` sets the color. */
  className?: string
}

/** A dashed line across the plot at `y`, with its label above the left end. */
export function ReferenceLine({
  y,
  x0,
  x1,
  label,
  className,
}: {
  y: number
  x0: number
  x1: number
  label?: string
  className?: string
}) {
  return (
    <g data-chart-part="reference" className={cn('text-destructive', className)}>
      <line x1={x0} x2={x1} y1={y} y2={y} className="stroke-current [stroke-dasharray:6_4]" />
      {label ? (
        <text x={x0 + 4} y={y - 6} className="fill-current text-xs">
          {label}
        </text>
      ) : null}
    </g>
  )
}

/** The vertical line under the pointer. */
export function Crosshair({ x, y0, y1, className }: { x: number; y0: number; y1: number; className?: string }) {
  return (
    <line
      data-chart-part="crosshair"
      x1={x}
      x2={x}
      y1={y0}
      y2={y1}
      className={cn('stroke-muted-foreground/60 pointer-events-none', className)}
    />
  )
}

/** A dot on a series where the pointer is. */
export function Point({ x, y, color, className }: { x: number; y: number; color: string; className?: string }) {
  return (
    <circle
      data-chart-part="point"
      cx={x}
      cy={y}
      r={3.5}
      style={seriesStyle(color)}
      className={cn('stroke-background pointer-events-none fill-(--series-color) [stroke-width:1.5]', className)}
    />
  )
}

/**
 * The tooltip, beside `x` (to its right on the left half, to its left on the
 * right half), kept inside a frame `width` by `height`.
 */
export function ChartTooltip({
  x,
  y,
  width,
  height,
  className,
  children,
}: {
  x: number
  y: number
  width: number
  height: number
  className?: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const element = ref.current
    if (element && (element.offsetWidth !== size.w || element.offsetHeight !== size.h)) {
      setSize({ w: element.offsetWidth, h: element.offsetHeight })
    }
  })
  const wanted = x > width / 2 ? x - 12 - size.w : x + 12
  const left = Math.max(0, Math.min(wanted, width - size.w))
  const top = Math.max(0, Math.min(y, height - size.h))
  return (
    <div
      ref={ref}
      data-chart-part="tooltip"
      className={cn(
        'bg-popover text-popover-foreground pointer-events-none absolute z-10 min-w-40 space-y-2 rounded-md border p-3 text-xs shadow-md',
        className,
      )}
      style={{ left, top, maxWidth: Math.min(384, width) }}
    >
      {children}
    </div>
  )
}

/** One line of a tooltip: a swatch in the series' color, a label and a value. */
export function TooltipRow({
  color,
  label,
  value,
  className,
}: {
  color?: string
  label: ReactNode
  value: ReactNode
  className?: string
}) {
  return (
    <div className={cn('flex justify-between gap-4', className)} style={color ? seriesStyle(color) : undefined}>
      <span className="flex min-w-0 items-center gap-1.5">
        {color ? <span className="size-2 shrink-0 rounded-sm bg-(--series-color)" /> : null}
        <span className="truncate">{label}</span>
      </span>
      <span className="tabular-nums">{value}</span>
    </div>
  )
}

export type LegendItem = {
  key: string
  label: ReactNode
  color: string
  /** An outlined swatch, for a range. */
  dashed?: boolean
}

/** A row of swatches and labels. */
export function Legend({ items, className }: { items: ReadonlyArray<LegendItem>; className?: string }) {
  return (
    <div
      data-chart-part="legend"
      className={cn('text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs', className)}
    >
      {items.map((item) => (
        <span key={item.key} className="inline-flex items-center gap-1.5" style={seriesStyle(item.color)}>
          <span
            className={cn(
              'size-2.5 shrink-0 rounded-sm',
              item.dashed ? 'border border-dashed border-(--series-color) bg-(--series-color)/20' : 'bg-(--series-color)',
            )}
          />
          {item.label}
        </span>
      ))}
    </div>
  )
}
