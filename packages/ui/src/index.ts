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
 * - `data-visualization/` shows data: figures, tables, charts.
 * - `controls/` changes what is shown or saved: buttons, fields, pickers,
 *   tabs, search, filters, paging, export, date ranges.
 * - `overlays/` open over the page: sheets, popovers, the query inspector.
 * - `layout/` frames a page: the page, cards.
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
export { Stat, type StatProps } from './data-visualization/stat'
export { Table, type Column, type TableProps, type TableRow, type TableSort } from './data-visualization/table'

// Controls
export { Button, type ButtonProps } from './controls/button'
export { Combobox, type ComboboxProps, type Option } from './controls/combobox'
export { Input } from './controls/input'
export { SaveStatus, type SaveStatusProps } from './controls/save-status'
export {
  ExportButton,
  FilterChip,
  Pager,
  SearchBox,
  type ExportButtonProps,
  type FilterChipProps,
  type PagerProps,
  type SearchBoxProps,
} from './controls/table-controls'
export { Tabs, type Tab, type TabsProps } from './controls/tabs'

// Overlays
export { Popover, type PopoverProps } from './overlays/popover'
export {
  dedent,
  QueryInspector,
  type InspectedQuery,
  type QueryInspectorProps,
  type WarehouseInfo,
} from './overlays/query-inspector'
export { Sheet, type SheetProps } from './overlays/sheet'
export { classifyTable, extractTables, tableCategoryStyles, type TableCategory } from './overlays/sql-tables'

// Layout
export { Card, type CardProps } from './layout/card'
export { Page, type PageProps } from './layout/page'
