import { useMutation, useQuery as useTanstackQuery } from '@tanstack/react-query'
import type { SlotValues } from '@nexus/query'

import { useNexus, type QueryResult, type Row } from './provider'

/** Every query this package runs is cached under this key prefix. */
export const NEXUS_QUERY_KEY = 'nexus.query'

export type UseQueryResult = {
  rows: Array<Row>
  columns: Array<string>
  /** True until the first result arrives. */
  loading: boolean
  /** True whenever a request is in flight, including a re-run. */
  fetching: boolean
  error: string | null
  refetch: () => void
}

/**
 * Run a statement and keep its rows. The statement is a fixed string; what
 * changes goes in `values`, by slot name. A change to either runs it again;
 * the same statement and values anywhere on the page run once.
 */
export function useQuery(
  statement: string,
  values: SlotValues = {},
  { enabled = true }: { enabled?: boolean } = {},
): UseQueryResult {
  const { query, queryClient } = useNexus()
  const result = useTanstackQuery<QueryResult>(
    {
      queryKey: [NEXUS_QUERY_KEY, statement, values],
      queryFn: () => query(statement, values),
      enabled,
      placeholderData: (previous) => previous,
    },
    queryClient,
  )
  return {
    rows: result.data?.rows ?? [],
    columns: result.data?.columns ?? [],
    loading: result.isPending && enabled,
    fetching: result.isFetching,
    error: result.error ? errorText(result.error) : null,
    refetch: () => void result.refetch(),
  }
}

export type UseActionResult<Result> = {
  run: (args?: Record<string, unknown>) => Promise<Result>
  pending: boolean
  error: string | null
}

/**
 * A named action. On success every query on the page runs again, so what the
 * action changed shows without a reload.
 */
export function useAction<Result = unknown>(name: string): UseActionResult<Result> {
  const { act, queryClient } = useNexus()
  const mutation = useMutation<Result, Error, Record<string, unknown>>(
    {
      mutationFn: async (args) => {
        if (!act) throw new Error(`No act() on <NexusProvider>, so "${name}" cannot run`)
        return (await act(name, args)) as Result
      },
      onSuccess: () => queryClient.invalidateQueries({ queryKey: [NEXUS_QUERY_KEY] }),
    },
    queryClient,
  )
  return {
    run: (args = {}) => mutation.mutateAsync(args),
    pending: mutation.isPending,
    error: mutation.error ? errorText(mutation.error) : null,
  }
}

function errorText(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (typeof data === 'string' && data) return data
  return error instanceof Error ? error.message : String(error)
}
