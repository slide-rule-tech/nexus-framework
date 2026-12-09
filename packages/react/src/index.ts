/**
 * @nexus/react — the blocks that talk to a backend. `NexusProvider` takes the
 * app's two functions (`query`, `act`); `useQuery` and `useAction` are what a
 * page or a block calls. Blocks: `Metric` (a `Stat` fed by a statement),
 * `DataTable` (a table fed by a statement), `ActionInput` and `ActionSelect`
 * (fields that save through an action), and `Inspector` (the query
 * inspector, with the app's own tabs).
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
export { DataTable, type DataTableColumn, type DataTableProps, type TableView } from './data-table'
export { ActionInput, ActionSelect, type ActionInputProps, type ActionSelectProps } from './fields'
export { Inspector, type InspectorProps } from './inspector'
export { Metric, type MetricProps } from './metric'
