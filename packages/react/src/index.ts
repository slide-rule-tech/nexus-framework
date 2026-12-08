/**
 * @nexus/react — the blocks that talk to a backend. `NexusProvider` takes the
 * app's two functions (`query`, `act`); `useQuery` and `useAction` are what a
 * page or a block calls; `Metric` is a `Stat` fed by a statement.
 */
export {
  NexusProvider,
  useNexus,
  type NexusBackend,
  type NexusProviderProps,
  type QueryResult,
  type Row,
} from './provider'
export {
  NEXUS_QUERY_KEY,
  useAction,
  useQuery,
  type UseActionResult,
  type UseQueryResult,
} from './hooks'
export { Metric, type MetricProps } from './metric'
