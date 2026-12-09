/**
 * @nexus/react — the blocks that talk to a backend. `NexusProvider` takes the
 * app's two functions (`query`, `act`); `useQuery` and `useAction` are what a
 * page or a block calls. They sit at the root; the blocks are in the same
 * folders as `@nexus/ui`'s:
 * - `data-visualization/`: `Metric` (a `Stat` fed by a statement) and
 *   `DataTable` (a table fed by a statement).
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
} from './provider'
export {
  errorText,
  NEXUS_QUERY_KEY,
  useAction,
  useQuery,
  type UseActionResult,
  type UseQueryResult,
} from './hooks'

// Data visualization
export { DataTable, type DataTableColumn, type DataTableProps, type TableView } from './data-visualization/data-table'
export { Metric, type MetricProps } from './data-visualization/metric'

// Controls
export { ActionInput, ActionSelect, type ActionInputProps, type ActionSelectProps } from './controls/action-fields'

// Overlays
export { Inspector, type InspectorProps } from './overlays/inspector'
