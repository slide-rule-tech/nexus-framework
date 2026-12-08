import { QueryClient } from '@tanstack/react-query'
import type { SlotValues } from '@nexus/query'
import { createContext, useContext, useState, type ReactNode } from 'react'

/** One row as the warehouse returns it: column name to raw value. */
export type Row = Record<string, unknown>

export type QueryResult = {
  rows: Array<Row>
  /** Result columns in SELECT order, present even when there are no rows. */
  columns: Array<string>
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

type NexusContextValue = NexusBackend & { queryClient: QueryClient }

const NexusContext = createContext<NexusContextValue | null>(null)

export type NexusProviderProps = NexusBackend & {
  /**
   * The cache that query results live in. Omitted, the provider makes its own
   * and hands it to each hook directly, so it never shadows an app's
   * `QueryClientProvider`.
   */
  queryClient?: QueryClient
  children: ReactNode
}

export function NexusProvider({ query, act, queryClient, children }: NexusProviderProps) {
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
    <NexusContext.Provider value={{ query, act, queryClient: queryClient ?? ownClient }}>
      {children}
    </NexusContext.Provider>
  )
}

export function useNexus(): NexusContextValue {
  const value = useContext(NexusContext)
  if (!value) throw new Error('A Nexus block or hook is outside <NexusProvider>')
  return value
}
