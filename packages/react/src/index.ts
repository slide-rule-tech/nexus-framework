/**
 * @nexus/react — the blocks that talk to a backend. `NexusProvider` takes the
 * app's two functions (`query`, `act`); `useQuery` and `useAction` are what a
 * page or a block calls.
 * - `hooks/`: the stud between the rendering blocks and the backend —
 *   `NexusProvider` (where the app plugs in `query`, `act` and the live-sync
 *   `version`), `useQuery` and `useAction`. Everything below reaches the
 *   server only through these.
 *
 * The blocks are wired versions of `@nexus/ui`'s, in the same folders:
 * - `data-visualization/`: `Metric` (a `Stat` fed by a statement),
 *   `DataTable` (a table fed by a statement) and `Chart` (any chart fed by a
 *   statement: it hands the rows to a ready chart or one built from parts).
 * - `controls/`: `ActionInput` and `ActionSelect`, fields that save through
 *   an action.
 * - `overlays/`: `Inspector`, the query inspector with the app's own tabs.
 */
export {
  NexusProvider,
  useNexus,
  type InspectorTabs,
  type NexusBackend,
  type NexusProviderProps,
  type QueryResult,
  type Row,
} from './hooks/provider'
export {
  errorText,
  NEXUS_QUERY_KEY,
  useAction,
  useQuery,
  type UseActionResult,
  type UseQueryResult,
} from './hooks/hooks'

// Data visualization
export { Chart, type ChartProps } from './data-visualization/chart'
export { DataTable, type DataTableColumn, type DataTableProps, type TableView } from './data-visualization/data-table'
export { Metric, type MetricProps } from './data-visualization/metric'

// Controls
export { ActionInput, ActionSelect, type ActionInputProps, type ActionSelectProps } from './controls/action-fields'

// Overlays
export { Inspector, type InspectorProps } from './overlays/inspector'
