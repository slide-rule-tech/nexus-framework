import { QueryClient } from '@tanstack/react-query'
import type { SlotValues } from '@nexus/query'
import type { Tab, WarehouseInfo } from '@nexus/ui'

import { NEXUS_QUERY_KEY } from './keys'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'

/** One row as the warehouse returns it: column name to raw value. */
export type Row = Record<string, unknown>

export type QueryResult = {
  rows: Array<Row>
  /** Result columns in SELECT order, present even when there are no rows. */
  columns: Array<string>
  /** What the server sent to the database, if it says: shown by the query inspector. */
  sql?: string
  /** Where it ran, if the server says: shown by the query inspector. */
  warehouse?: WarehouseInfo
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
/**
 * The app's own tabs for a block's inspector, by the block's id. `button`
 * names the tab a speech-bubble button opens; `open` opens the inspector on
 * that tab when the page loads (a link to one comment).
 */
export type InspectorTabs = (id: string) => { tabs: Array<Tab>; button?: string; open?: boolean } | null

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
  /**
   * Anything that changes when data the page reads may have changed
   * elsewhere: another browser's write, a job. Each change runs every query
   * again. (A write through `act` in this browser does that by itself.)
   */
  version?: string | number
  children: ReactNode
}

export function NexusProvider({ query, act, queryClient, inspectorTabs, version, children }: NexusProviderProps) {
  const [ownClient] = useState(
    () =>
      queryClient ??
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
        },
      }),
  )
  const client = queryClient ?? ownClient
  const seen = useRef(version)
  useEffect(() => {
    if (seen.current === version) return
    // The first value to arrive is not a change: the page's reads are
    // already running against it, so they are not sent twice on load.
    const first = seen.current === undefined
    seen.current = version
    if (!first) void client.invalidateQueries({ queryKey: [NEXUS_QUERY_KEY] })
  }, [client, version])
  return (
    <NexusContext.Provider value={{ query, act, inspectorTabs, queryClient: client }}>
      {children}
    </NexusContext.Provider>
  )
}

export function useNexus(): NexusContextValue {
  const value = useContext(NexusContext)
  if (!value) throw new Error('A Nexus block or hook is outside <NexusProvider>')
  return value
}
