import { scaleBand, scaleLinear } from 'd3-scale'
import { stack, stackOffsetDiverging } from 'd3-shape'
import { useRef, type PointerEvent, type ReactNode } from 'react'

import { cn } from '../../cn'
import { textWidth, toNumber, valueExtent, type ChartRow } from './chart-math'
import {
  AxisBottom,
  AxisLeft,
  ChartFrame,
  ChartTooltip,
  formatNumber,
  Grid,
  Legend,
  ReferenceLine,
  seriesColor,
  seriesStyle,
  TooltipRow,
  useChartHover,
  type ChartClassNames,
  type ChartSeries,
  type Reference,
  type ValueFormat,
} from './chart-parts'

export type BarChartProps = {
  /** One row per category, in the order to draw them (the statement orders them). */
  rows: ReadonlyArray<ChartRow>
  /** The category column. */
  category: string
  /** One bar (or one segment, stacked) per series in each category. */
  series: ReadonlyArray<ChartSeries>
  /** `vertical` (the default): bars stand up. `horizontal`: bars run right, categories down the left. */
  orientation?: 'vertical' | 'horizontal'
  /** Stack the series in one bar; negatives stack below zero. Default: side by side. */
  stacked?: boolean
  /** Height in pixels. Default 320. */
  height?: number
  valueFormat?: ValueFormat
  /** How a category is labelled. Default: its text, or "(none)". */
  categoryFormat?: (value: unknown) => string
  /** Widest category label down the left, in pixels, when horizontal. Default 180. */
  maxCategoryWidth?: number
  /** Values the value axis must reach. Default: zero. */
  include?: ReadonlyArray<number>
  references?: ReadonlyArray<Reference>
  /** The tooltip's content for the hovered row. Default: the category and each series. */
  tooltip?: (row: ChartRow) => ReactNode
  /** Default true. */
  legend?: boolean
  /** For screen readers. */
  label?: string
  className?: string
  classNames?: ChartClassNames
}

type Segment = { key: string; color: string; className?: string; from: number; to: number }

function defaultCategory(value: unknown): string {
  return value == null || value === '' ? '(none)' : String(value)
}

function clip(text: string, width: number): string {
  const fits = Math.max(3, Math.floor(width / 6.6))
  return text.length <= fits ? text : `${text.slice(0, fits - 1)}…`
}

/** Bars by category, from rows it is given: side by side or stacked, standing up or running right. */
export function BarChart({
  rows,
  category,
  series,
  orientation = 'vertical',
  stacked = false,
  height = 320,
  valueFormat = 'number',
  categoryFormat = defaultCategory,
  maxCategoryWidth = 180,
  include = [0],
  references = [],
  tooltip,
  legend = true,
  label,
  className,
  classNames = {},
}: BarChartProps) {
  const root = useRef<HTMLDivElement>(null)
  const { hover, bind } = useChartHover<{ index: number; x: number; y: number }>(root, rows)
  const colors = series.map((s, i) => seriesColor(s, i))
  const keys = series.map((s) => s.key)
  const categories = rows.map((row, index) => ({ index, label: categoryFormat(row[category]) }))

  // Each row's segments, as [from, to] in values.
  const segments: Array<Array<Segment>> = rows.map(() => [])
  if (stacked) {
    const layers = stack<ChartRow>()
      .keys(keys)
      .value((row, key) => toNumber(row[key]) ?? 0)
      .offset(stackOffsetDiverging)([...rows])
    layers.forEach((layer, i) =>
      layer.forEach(([from, to], r) =>
        segments[r].push({ key: keys[i], color: colors[i], className: series[i].className, from, to }),
      ),
    )
  } else {
    rows.forEach((row, r) =>
      series.forEach((s, i) =>
        segments[r].push({ key: s.key, color: colors[i], className: s.className, from: 0, to: toNumber(row[s.key]) ?? 0 }),
      ),
    )
  }
  const extent = valueExtent(
    segments.flatMap((list) => list.flatMap((s) => [s.from, s.to])),
    [...include, ...references.map((r) => r.value)],
  )
  const value = scaleLinear().domain(extent).nice(5)
  const valueTicks = value.ticks(5).map((v) => ({ value: v, label: formatNumber(v, valueFormat) }))
  const horizontal = orientation === 'horizontal'

  return (
    <div ref={root} data-block="bar-chart" className={cn('space-y-3', className)}>
      <ChartFrame height={height} label={label} className={classNames.frame}>
        {(width) => {
          const leftLabels = horizontal ? categories.map((c) => c.label) : valueTicks.map((t) => t.label)
          const left = Math.min(horizontal ? maxCategoryWidth : Infinity, Math.max(16, ...leftLabels.map(textWidth))) + 12
          const margin = { top: 12, right: 16, bottom: 28, left }
          const right = Math.max(margin.left + 1, width - margin.right)
          const bottom = height - margin.bottom
          const band = scaleBand<number>()
            .domain(categories.map((c) => c.index))
            .range(horizontal ? [margin.top, bottom] : [margin.left, right])
            .paddingInner(0.25)
            .paddingOuter(0.15)
          const vs = value.copy().range(horizontal ? [margin.left, right] : [bottom, margin.top])
          const inner = scaleBand<string>().domain(keys).range([0, band.bandwidth()]).paddingInner(0.1)

          const rect = (r: number, s: Segment) => {
            const start = band(r) ?? 0
            const offset = stacked ? 0 : (inner(s.key) ?? 0)
            const thickness = stacked ? band.bandwidth() : inner.bandwidth()
            const a = vs(Math.min(s.from, s.to))
            const b = vs(Math.max(s.from, s.to))
            return horizontal
              ? { x: a, y: start + offset, width: Math.max(0, b - a), height: thickness }
              : { x: start + offset, y: b, width: thickness, height: Math.max(0, a - b) }
          }
          const read = (index: number) => (event: PointerEvent<SVGElement>) => {
            const box = (event.currentTarget as SVGGraphicsElement).ownerSVGElement?.getBoundingClientRect()
            if (!box) return null
            return { index, x: event.clientX - box.left, y: Math.max(0, event.clientY - box.top - 24) }
          }
          // Each category's hover zone: its bar and half the gap either side.
          const zone = (index: number) => (band(index) ?? 0) - (band.step() - band.bandwidth()) / 2
          const categoryTicks = categories.map((c) => ({
            at: (band(c.index) ?? 0) + band.bandwidth() / 2,
            label: horizontal ? clip(c.label, margin.left - 12) : clip(c.label, band.step()),
          }))
          const valueAxis = valueTicks.map((t) => ({ at: vs(t.value), label: t.label }))

          return (
            <>
              <svg width={width} height={height} className="block overflow-visible">
                <Grid
                  orientation={horizontal ? 'vertical' : 'horizontal'}
                  at={valueAxis.map((t) => t.at)}
                  from={horizontal ? margin.top : margin.left}
                  to={horizontal ? bottom : right}
                  className={classNames.grid}
                />
                <AxisLeft
                  ticks={horizontal ? categoryTicks : valueAxis}
                  x={margin.left}
                  className={classNames.axis}
                  tickClassName={classNames.tick}
                />
                <AxisBottom
                  ticks={horizontal ? valueAxis : categoryTicks}
                  y={bottom}
                  x0={margin.left}
                  x1={right}
                  className={classNames.axis}
                  tickClassName={classNames.tick}
                />
                {hover ? (
                  <rect
                    data-chart-part="highlight"
                    {...(horizontal
                      ? { x: margin.left, width: right - margin.left, y: band(hover.index) ?? 0, height: band.bandwidth() }
                      : { y: margin.top, height: bottom - margin.top, x: band(hover.index) ?? 0, width: band.bandwidth() })}
                    className={cn('fill-muted/60 pointer-events-none', classNames.highlight)}
                  />
                ) : null}
                {segments.map((list, r) =>
                  list.map((s) => (
                    <rect
                      key={`${r}-${s.key}`}
                      data-chart-part="bar"
                      data-series={s.key}
                      {...rect(r, s)}
                      style={seriesStyle(s.color)}
                      className={cn('pointer-events-none fill-(--series-color)', classNames.bar, s.className)}
                    />
                  )),
                )}
                {references.map((ref) => {
                  const at = vs(ref.value)
                  return horizontal ? (
                    <g key={`${ref.value}-${ref.label ?? ''}`} data-chart-part="reference" className={cn('text-destructive', classNames.reference, ref.className)}>
                      <line x1={at} x2={at} y1={margin.top} y2={bottom} className="stroke-current [stroke-dasharray:6_4]" />
                      {ref.label ? <text x={at + 4} y={margin.top + 10} className="fill-current text-xs">{ref.label}</text> : null}
                    </g>
                  ) : (
                    <ReferenceLine key={`${ref.value}-${ref.label ?? ''}`} y={at} x0={margin.left} x1={right} label={ref.label}
                      className={cn(classNames.reference, ref.className)} />
                  )
                })}
                {categories.map((c) => (
                  <rect
                    key={c.index}
                    {...(horizontal
                      ? { x: margin.left, width: Math.max(0, right - margin.left), y: zone(c.index), height: band.step() }
                      : { y: margin.top, height: Math.max(0, bottom - margin.top), x: zone(c.index), width: band.step() })}
                    className="fill-transparent"
                    {...bind(read(c.index))}
                  />
                ))}
              </svg>
              {hover && rows[hover.index] ? (
                <ChartTooltip x={hover.x} y={hover.y} width={width} height={height} className={classNames.tooltip}>
                  {tooltip ? (
                    tooltip(rows[hover.index])
                  ) : (
                    <>
                      <div className="font-medium">{categories[hover.index].label}</div>
                      <div className="space-y-0.5">
                        {series.map((s, i) => (
                          <TooltipRow key={`${i}-${s.key}`} color={colors[i]} label={s.label}
                            value={formatNumber(toNumber(rows[hover.index][s.key]), valueFormat)} />
                        ))}
                      </div>
                    </>
                  )}
                </ChartTooltip>
              ) : null}
            </>
          )
        }}
      </ChartFrame>
      {legend ? (
        <Legend
          items={series.map((s, i) => ({ key: `${i}-${s.key}`, label: s.label, color: colors[i] }))}
          className={classNames.legend}
        />
      ) : null}
    </div>
  )
}
