import { QueryClient } from '@tanstack/react-query'
import type { SlotValues } from '@nexus/query'
import type { Tab } from '@nexus/ui'
import { createContext, useContext, useState, type ReactNode } from 'react'

/** One row as the warehouse returns it: column name to raw value. */
export type Row = Record<string, unknown>

export type QueryResult = {
  rows: Array<Row>
  /** Result columns in SELECT order, present even when there are no rows. */
  columns: Array<string>
  /** What the server sent to the database, if it says: shown by the query inspector. */
  sql?: string
}

/**
 * The whole coupling between the blocks and a backend. `query` runs a
 * statement with its slot values (see `@nexus/query`) and returns rows;
 * `act` runs a named action with its arguments. Everything else (auth,
 * batching, which database, which server function) is the app's business.
 */
export type NexusBackend = {
  query: (statement: string, values: SlotValues) => Promise<QueryResult>
  act?: (name: string, args: Record<string, unknown>) => Promise<unknown>
}

/**
 * Tabs an app adds to every block's query inspector, given the block's `id`
 * (comments on the block, say). `button` names a tab that also gets its own
 * button beside the code button.
 */
export type InspectorTabs = (id: string) => { tabs: Array<Tab>; button?: string } | null

type NexusContextValue = NexusBackend & {
  queryClient: QueryClient
  inspectorTabs?: InspectorTabs
}

const NexusContext = createContext<NexusContextValue | null>(null)

export type NexusProviderProps = NexusBackend & {
  /**
   * The cache that query results live in. Omitted, the provider makes its own
   * and hands it to each hook directly, so it never shadows an app's
   * `QueryClientProvider`.
   */
  queryClient?: QueryClient
  inspectorTabs?: InspectorTabs
  children: ReactNode
}

export function NexusProvider({ query, act, queryClient, inspectorTabs, children }: NexusProviderProps) {
  const [ownClient] = useState(
    () =>
      queryClient ??
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
        },
      }),
  )
  return (
    <NexusContext.Provider value={{ query, act, inspectorTabs, queryClient: queryClient ?? ownClient }}>
      {children}
    </NexusContext.Provider>
  )
}

export function useNexus(): NexusContextValue {
  const value = useContext(NexusContext)
  if (!value) throw new Error('A Nexus block or hook is outside <NexusProvider>')
  return value
}
