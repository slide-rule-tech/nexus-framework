import { scaleLinear, scaleTime } from 'd3-scale'
import { area, curveLinear, curveMonotoneX, curveStepAfter, line, type CurveFactory } from 'd3-shape'
import { useState, type PointerEvent, type ReactNode } from 'react'

import { cn } from '../../cn'
import { nearestIndex, textWidth, toNumber, toTime, valueExtent, type ChartRow } from './chart-math'
import {
  AxisBottom,
  AxisLeft,
  ChartFrame,
  ChartTooltip,
  Crosshair,
  formatDay,
  formatNumber,
  Grid,
  Legend,
  Point,
  ReferenceLine,
  seriesColor,
  seriesStyle,
  timeTickFormat,
  TooltipRow,
  type ChartClassNames,
  type ChartSeries,
  type Reference,
  type ValueFormat,
} from './chart-parts'

/**
 * A series over time. `line` (the default) and `area` draw the column `key`;
 * `band` fills between the columns `low` and `high`, and `key` only names it.
 * A null cell leaves a gap.
 */
export type TimeSeries =
  | (ChartSeries & { mark?: 'line' | 'area' })
  | (ChartSeries & { mark: 'band'; low: string; high: string })

export type TimeSeriesChartProps = {
  /** One row per point, in time order (the statement orders them). */
  rows: ReadonlyArray<ChartRow>
  /** The time column: dates, timestamps or epoch milliseconds. */
  x: string
  /** Drawn in this order, so the first is at the back. */
  series: ReadonlyArray<TimeSeries>
  /** `step` holds each value until the next point: a running total. Default `linear`. */
  curve?: 'linear' | 'step' | 'monotone'
  /** Height in pixels. Default 320. */
  height?: number
  yFormat?: ValueFormat
  /** Tick labels. Default: month and day, or month and year across years. */
  xFormat?: (time: number) => string
  /** Values the value axis must reach. Default: zero. */
  include?: ReadonlyArray<number>
  /** Lines across the plot, such as a target. */
  references?: ReadonlyArray<Reference>
  /** The tooltip's content for the hovered row. Default: the date and each series. */
  tooltip?: (row: ChartRow) => ReactNode
  /** Default true. */
  legend?: boolean
  /** For screen readers. */
  label?: string
  className?: string
  classNames?: ChartClassNames
}

const CURVES: Record<NonNullable<TimeSeriesChartProps['curve']>, CurveFactory> = {
  linear: curveLinear,
  step: curveStepAfter,
  monotone: curveMonotoneX,
}

/**
 * Values over time as lines, areas and bands, from rows it is given. Hover
 * shows a crosshair, the points under it and a tooltip.
 */
export function TimeSeriesChart({
  rows,
  x,
  series,
  curve = 'linear',
  height = 320,
  yFormat = 'number',
  xFormat,
  include = [0],
  references = [],
  tooltip,
  legend = true,
  label,
  className,
  classNames = {},
}: TimeSeriesChartProps) {
  const [hover, setHover] = useState<number | null>(null)

  const points = rows.flatMap((row) => {
    const t = toTime(row[x])
    return t == null ? [] : [{ t, row }]
  })
  const colors = series.map((s, i) => seriesColor(s, i))
  const valuesOf = (s: TimeSeries) =>
    s.mark === 'band'
      ? points.flatMap((p) => [toNumber(p.row[s.low]), toNumber(p.row[s.high])])
      : points.map((p) => toNumber(p.row[s.key]))
  const extent = valueExtent(
    series.flatMap(valuesOf),
    [...include, ...references.map((r) => r.value)],
  )

  const first = points[0]?.t ?? 0
  const last = points.at(-1)?.t ?? first
  const domain: [number, number] = first === last ? [first - 86_400_000, last + 86_400_000] : [first, last]
  const y = scaleLinear().domain(extent).nice(5)
  const yTicks = y.ticks(5).map((v) => ({ value: v, label: formatNumber(v, yFormat) }))
  const tickFormat = xFormat ?? timeTickFormat(domain)

  const legendItems = series.map((s, i) => ({ key: s.key, label: s.label, color: colors[i], dashed: s.mark === 'band' }))

  return (
    <div data-block="time-series-chart" className={cn('space-y-3', className)}>
      <ChartFrame height={height} label={label} className={classNames.frame}>
        {(width) => {
          const margin = {
            top: 12,
            right: 16,
            bottom: 28,
            left: Math.max(...yTicks.map((t) => textWidth(t.label)), 16) + 12,
          }
          const innerRight = Math.max(margin.left + 1, width - margin.right)
          const bottom = height - margin.bottom
          const xs = scaleTime().domain(domain).range([margin.left, innerRight])
          const ys = y.copy().range([bottom, margin.top])
          const xAt = (t: number) => xs(t)
          const baseline = ys(Math.max(extent[0], Math.min(0, extent[1])))
          const shape = CURVES[curve]
          const ticks = xs
            .ticks(Math.max(2, Math.floor((innerRight - margin.left) / 90)))
            .map((d) => ({ at: xs(d), label: tickFormat(d.getTime()) }))

          const hovered = hover == null ? null : points[hover]
          const onMove = (event: PointerEvent<SVGRectElement>) => {
            const box = event.currentTarget.ownerSVGElement?.getBoundingClientRect()
            if (!box || points.length === 0) return
            const t = xs.invert(event.clientX - box.left).getTime()
            setHover(nearestIndex(points.map((p) => p.t), t))
          }

          return (
            <>
              <svg width={width} height={height} className="block overflow-visible">
                <Grid
                  orientation="horizontal"
                  at={yTicks.map((t) => ys(t.value))}
                  from={margin.left}
                  to={innerRight}
                  className={classNames.grid}
                />
                <AxisLeft
                  ticks={yTicks.map((t) => ({ at: ys(t.value), label: t.label }))}
                  x={margin.left}
                  className={classNames.axis}
                  tickClassName={classNames.tick}
                />
                <AxisBottom
                  ticks={ticks}
                  y={bottom}
                  x0={margin.left}
                  x1={innerRight}
                  className={classNames.axis}
                  tickClassName={classNames.tick}
                />
                {series.map((s, i) => {
                  if (s.mark === 'band') {
                    const lo = (p: { row: ChartRow }) => toNumber(p.row[s.low])
                    const hi = (p: { row: ChartRow }) => toNumber(p.row[s.high])
                    const defined = (p: { row: ChartRow }) => lo(p) != null && hi(p) != null
                    const fill = area<(typeof points)[number]>()
                      .defined(defined)
                      .curve(shape)
                      .x((p) => xAt(p.t))
                      .y0((p) => ys(lo(p)!))
                      .y1((p) => ys(hi(p)!))
                    const edge = (get: typeof lo) =>
                      line<(typeof points)[number]>()
                        .defined(defined)
                        .curve(shape)
                        .x((p) => xAt(p.t))
                        .y((p) => ys(get(p)!))(points) ?? undefined
                    return (
                      <g key={s.key} data-chart-part="band" data-series={s.key} style={seriesStyle(colors[i])}
                        className={cn(classNames.band, s.className)}>
                        <path d={fill(points) ?? undefined} className="fill-(--series-color) [fill-opacity:0.15]" />
                        <path d={edge(lo)} className="fill-none stroke-(--series-color) [stroke-dasharray:4_3]" />
                        <path d={edge(hi)} className="fill-none stroke-(--series-color) [stroke-dasharray:4_3]" />
                      </g>
                    )
                  }
                  const value = (p: { row: ChartRow }) => toNumber(p.row[s.key])
                  const path = line<(typeof points)[number]>()
                    .defined((p) => value(p) != null)
                    .curve(shape)
                    .x((p) => xAt(p.t))
                    .y((p) => ys(value(p)!))(points)
                  const fill =
                    s.mark === 'area'
                      ? area<(typeof points)[number]>()
                          .defined((p) => value(p) != null)
                          .curve(shape)
                          .x((p) => xAt(p.t))
                          .y0(baseline)
                          .y1((p) => ys(value(p)!))(points)
                      : null
                  return (
                    <g key={s.key} data-chart-part="mark" data-series={s.key} style={seriesStyle(colors[i])}
                      className={cn(classNames.mark, s.className)}>
                      {fill ? <path d={fill} className="fill-(--series-color) [fill-opacity:0.35]" /> : null}
                      <path d={path ?? undefined} className="fill-none stroke-(--series-color) [stroke-width:2]" />
                    </g>
                  )
                })}
                {references.map((r) => (
                  <ReferenceLine
                    key={`${r.value}-${r.label ?? ''}`}
                    y={ys(r.value)}
                    x0={margin.left}
                    x1={innerRight}
                    label={r.label}
                    className={cn(classNames.reference, r.className)}
                  />
                ))}
                {hovered ? (
                  <>
                    <Crosshair x={xAt(hovered.t)} y0={margin.top} y1={bottom} className={classNames.crosshair} />
                    {series.flatMap((s, i) => {
                      const v = toNumber(hovered.row[s.mark === 'band' ? s.high : s.key])
                      return v == null || s.mark === 'band'
                        ? []
                        : [<Point key={s.key} x={xAt(hovered.t)} y={ys(v)} color={colors[i]} className={classNames.point} />]
                    })}
                  </>
                ) : null}
                <rect
                  x={margin.left}
                  y={margin.top}
                  width={Math.max(0, innerRight - margin.left)}
                  height={Math.max(0, bottom - margin.top)}
                  className="fill-transparent"
                  onPointerMove={onMove}
                  onPointerLeave={() => setHover(null)}
                />
              </svg>
              {hovered ? (
                <ChartTooltip x={xAt(hovered.t)} y={margin.top} width={width} className={classNames.tooltip}>
                  {tooltip ? (
                    tooltip(hovered.row)
                  ) : (
                    <>
                      <div className="font-medium">{formatDay(hovered.t)}</div>
                      <div className="space-y-0.5">
                        {series.flatMap((s, i) => {
                          if (s.mark === 'band') {
                            const lo = toNumber(hovered.row[s.low])
                            const hi = toNumber(hovered.row[s.high])
                            if (lo == null && hi == null) return []
                            const value = `${formatNumber(lo, yFormat)} – ${formatNumber(hi, yFormat)}`
                            return [<TooltipRow key={s.key} color={colors[i]} label={s.label} value={value} />]
                          }
                          const v = toNumber(hovered.row[s.key])
                          if (v == null) return []
                          return [<TooltipRow key={s.key} color={colors[i]} label={s.label} value={formatNumber(v, yFormat)} />]
                        })}
                      </div>
                    </>
                  )}
                </ChartTooltip>
              ) : null}
            </>
          )
        }}
      </ChartFrame>
      {legend ? <Legend items={legendItems} className={classNames.legend} /> : null}
    </div>
  )
}
