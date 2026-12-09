/**
 * @nexus/ui — rendering blocks: each draws what it is given and fetches
 * nothing. Styled with Tailwind against the app's theme tokens (`bg-card`,
 * `text-muted-foreground`, …), so an app that consumes this package must let
 * Tailwind scan it: `@source "<path to>/packages/ui/src";` in its CSS.
 *
 * Every block's root carries `data-block="<name>"`, so a stylesheet can
 * reach any of them.
 */
export { cn } from './cn'
export {
  formatRelativeDay,
  formatValue,
  isTemporalFormat,
  type FormatSpec,
  type FormatType,
} from './format'
export { Button, type ButtonProps } from './button'
export { Card, type CardProps } from './card'
export { Combobox, type ComboboxProps, type Option } from './combobox'
export { Input } from './input'
export { Page, type PageProps } from './page'
export { Popover, type PopoverProps } from './popover'
export {
  dedent,
  QueryInspector,
  type InspectedQuery,
  type QueryInspectorProps,
  type WarehouseInfo,
} from './query-inspector'
export { classifyTable, extractTables, tableCategoryStyles, type TableCategory } from './sql-tables'
export { SaveStatus, type SaveStatusProps } from './save-status'
export { Sheet, type SheetProps } from './sheet'
export { Stat, type StatProps } from './stat'
export { Table, type Column, type TableProps, type TableRow, type TableSort } from './table'
export { Tabs, type Tab, type TabsProps } from './tabs'
export {
  ExportButton,
  FilterChip,
  Pager,
  SearchBox,
  type ExportButtonProps,
  type FilterChipProps,
  type PagerProps,
  type SearchBoxProps,
} from './toolbar'
