/**
 * @nexus/ui — rendering blocks: each draws what it is given and fetches
 * nothing. Styled with Tailwind against the app's theme tokens (`bg-card`,
 * `text-muted-foreground`, …), so an app that consumes this package must let
 * Tailwind scan it: `@source "<path to>/packages/ui/src";` in its CSS.
 */
export { cn } from './cn'
export {
  formatRelativeDay,
  formatValue,
  isTemporalFormat,
  type FormatSpec,
  type FormatType,
} from './format'
export { Stat, type StatProps } from './stat'
