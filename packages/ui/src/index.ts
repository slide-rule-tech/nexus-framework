/**
 * @nexus/ui — rendering blocks: each draws what it is given and fetches
 * nothing. Styled with Tailwind against the app's theme tokens (`bg-card`,
 * `text-muted-foreground`, …), so an app that consumes this package must let
 * Tailwind scan it: `@source "<path to>/packages/ui/src";` in its CSS.
 *
 * Every block's root carries `data-block="<name>"`, so a stylesheet can
 * reach any of them.
 *
 * Folders, the same in `@nexus/react`:
 * - `data-visualization/` shows data: figures, tables, charts. A chart is
 *   d3 math and React SVG, built from parts (`charts/chart-parts.tsx`) that
 *   a one-off chart can use too; no animation.
 * - `controls/` changes what is shown or saved: buttons, fields, pickers,
 *   tabs, search, filters, paging, export, date ranges.
 * - `overlays/` open over the page: sheets, popovers, the query inspector.
 * - `layout/` frames a page: the page, cards, sections, labelled fields, notices.
 */
export { cn } from './cn'
export {
  formatRelativeDay,
  formatValue,
  isTemporalFormat,
  type FormatSpec,
  type FormatType,
} from './format'

// Data visualization
export { Badge, type BadgeProps } from './data-visualization/badge'
export {
  PivotGrid,
  periodLabel,
  type PivotGridCell,
  type PivotGridData,
  type PivotGridProps,
  type PivotGridSort,
} from './data-visualization/pivot-grid'
export { Stat, type StatProps } from './data-visualization/stat'
export { Table, type Column, type TableProps, type TableRow, type TableSort } from './data-visualization/table'
export { Tree, type TreeProps, type TreeRow } from './data-visualization/tree'
export { BarChart, type BarChartProps } from './data-visualization/charts/bar-chart'
export { TimeSeriesChart, type TimeSeries, type TimeSeriesChartProps } from './data-visualization/charts/time-series-chart'
export { nearestIndex, toNumber, toTime, valueExtent, type ChartRow } from './data-visualization/charts/chart-math'
export {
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
  type ChartPart,
  type ChartSeries,
  type LegendItem,
  type Margin,
  type Reference,
  type Tick,
  type ValueFormat,
} from './data-visualization/charts/chart-parts'

// Controls
export { Button, LinkButton, buttonClass, type ButtonProps, type LinkButtonProps } from './controls/button'
export { Calendar, type CalendarProps } from './controls/calendar'
export { Checkbox, type CheckboxProps } from './controls/checkbox'
export {
  DateRangePicker,
  defaultDateRangePresets,
  type DateRangePickerProps,
  type DateRangePreset,
} from './controls/date-range-picker'
export {
  addDays,
  addMonths,
  endOfMonth,
  formatDate,
  formatRange,
  fromLocalDate,
  isDay,
  startOfMonth,
  toLocalDate,
  today,
  type DateRange,
} from './controls/dates'
export { Combobox, type ComboboxProps, type Option } from './controls/combobox'
export { MultiCombobox, type MultiComboboxProps, type NestedOption } from './controls/multi-combobox'
export { Input } from './controls/input'
export { SaveStatus, type SaveStatusProps } from './controls/save-status'
export {
  ColumnsMenu,
  ExportButton,
  FilterChip,
  Pager,
  RangeChip,
  SearchBox,
  type ColumnsMenuProps,
  type ExportButtonProps,
  type FilterChipProps,
  type PagerProps,
  type RangeChipProps,
  type SearchBoxProps,
} from './controls/table-controls'
export { Tabs, type Tab, type TabsProps } from './controls/tabs'
export { Textarea } from './controls/textarea'

// Overlays
export { Dialog, type DialogProps } from './overlays/dialog'
export { Popover, type PopoverProps } from './overlays/popover'
export {
  dedent,
  QueryInspector,
  type InspectedQuery,
  type QueryInspectorProps,
  type WarehouseInfo,
} from './overlays/query-inspector'
export { Sheet, type SheetProps } from './overlays/sheet'
export { Tooltip, type TooltipProps } from './overlays/tooltip'
export { classifyTable, extractTables, tableCategoryStyles, type TableCategory } from './overlays/sql-tables'

// Layout
export { Card, type CardProps } from './layout/card'
export { Fields, Section, type Field, type FieldsProps, type SectionProps } from './layout/fields'
export { Notice, type NoticeProps } from './layout/notice'
export { Page, type PageProps } from './layout/page'
export {
  SidebarLayout,
  SidebarLinks,
  SidebarNav,
  TopBar,
  type SidebarGroup,
  type SidebarItem,
  type SidebarLink,
  type SidebarLinksProps,
  type SidebarLayoutProps,
  type SidebarLinkRenderer,
  type SidebarNavProps,
} from './layout/sidebar-layout'
