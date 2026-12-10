import { useMutation, useQuery as useTanstackQuery } from '@tanstack/react-query'
import { inlineValues, type SlotValues } from '@nexus/query'
import type { InspectedQuery } from '@nexus/ui'
import { useMemo } from 'react'

import { useNexus, type QueryResult, type Row } from './provider'

import { NEXUS_QUERY_KEY } from './keys'

export { NEXUS_QUERY_KEY }

/** The key prefix of reads made with `live: false`: no action or `version` change re-runs them. */
export const NEXUS_STATIC_QUERY_KEY = 'nexus.static'

export type UseQueryResult = {
  rows: Array<Row>
  columns: Array<string>
  /** True until the first result arrives. */
  loading: boolean
  /** True whenever a request is in flight, including a re-run. */
  fetching: boolean
  error: string | null
  refetch: () => void
  /** What the query inspector shows for this query. */
  inspect: InspectedQuery
}

export type UseQueryOptions = {
  enabled?: boolean
  /** Names the query in the inspector. */
  label?: string
  /**
   * Run again after every action and whenever the provider's `version`
   * moves. Default true. False for rows that never change while a page is
   * open and are costly to send again (geometry, an archive): read once and
   * kept until the page goes.
   */
  live?: boolean
  /**
   * While new values load, show the rows for the old ones. Default true: a
   * table paging or a chart changing range stays steady. False for a read of
   * ONE thing by its id (a sheet, a dialog about a row): the last thing's rows
   * must not show under the next one's header, so it reads as loading.
   */
  keepPrevious?: boolean
}

/**
 * Run a statement and keep its rows. The statement is a fixed string; what
 * changes goes in `values`, by slot name. A change to either runs it again;
 * the same statement and values anywhere on the page run once.
 */
export function useQuery(
  statement: string,
  values: SlotValues = {},
  { enabled = true, label, live = true, keepPrevious = true }: UseQueryOptions = {},
): UseQueryResult {
  const { query, queryClient } = useNexus()
  const result = useTanstackQuery<QueryResult>(
    {
      queryKey: [live ? NEXUS_QUERY_KEY : NEXUS_STATIC_QUERY_KEY, statement, values],
      queryFn: () => query(statement, values),
      enabled,
      ...(live ? {} : { staleTime: Infinity, gcTime: Infinity }),
      placeholderData: keepPrevious ? (previous) => previous : undefined,
    },
    queryClient,
  )
  const error = result.error ? errorText(result.error) : null
  const rows = result.data?.rows
  const sql = result.data?.sql
  const warehouse = result.data?.warehouse
  const inspect = useMemo<InspectedQuery>(
    () => ({
      label,
      statement,
      values: values as Record<string, unknown>,
      runnable: tryInline(statement, values),
      sql,
      warehouse,
      error,
      rowCount: rows?.length,
    }),
    [label, statement, values, sql, warehouse, error, rows],
  )
  return {
    rows: rows ?? [],
    columns: result.data?.columns ?? [],
    loading: result.isPending && enabled,
    fetching: result.isFetching,
    error,
    refetch: () => void result.refetch(),
    inspect,
  }
}

export type UseActionResult<Result> = {
  run: (args?: Record<string, unknown>) => Promise<Result>
  pending: boolean
  error: string | null
  /** Forget the last error. */
  reset: () => void
}

/**
 * A named action. On success every query on the page runs again, so what the
 * action changed shows without a reload; `run` resolves once they have.
 * `refresh: false` is for an action that changes nothing a page reads (an
 * upload URL, a model reading a photo): it skips the re-run.
 */
export function useAction<Result = unknown>(
  name: string,
  { refresh = true }: { refresh?: boolean } = {},
): UseActionResult<Result> {
  const { act, queryClient } = useNexus()
  const mutation = useMutation<Result, Error, Record<string, unknown>>(
    {
      mutationFn: async (args) => {
        if (!act) throw new Error(`No act() on <NexusProvider>, so "${name}" cannot run`)
        return (await act(name, args)) as Result
      },
      onSuccess: () => (refresh ? queryClient.invalidateQueries({ queryKey: [NEXUS_QUERY_KEY] }) : undefined),
    },
    queryClient,
  )
  return {
    run: (args = {}) => mutation.mutateAsync(args),
    pending: mutation.isPending,
    error: mutation.error ? errorText(mutation.error) : null,
    reset: mutation.reset,
  }
}

export type UseActionQueryResult<Result> = {
  data: Result | undefined
  loading: boolean
  fetching: boolean
  error: string | null
  refetch: () => void
}

export type UseActionQueryOptions<Result = unknown> = {
  enabled?: boolean
  /**
   * Run again after every action and whenever the provider's `version`
   * moves. Default true. False for a read that is costly or reaches outside
   * the app (a live device, a third-party API): it runs on mount, on
   * `refetch` and on `refetchInterval` only.
   */
  live?: boolean
  /**
   * Run again every this many milliseconds while mounted (a job's progress);
   * false or omitted: never. A function decides from the latest answer
   * ("poll while something is running").
   */
  refetchInterval?: number | false | ((data: Result | undefined) => number | false)
  /** As `useQuery`'s: false for a read of one thing by its id. Default true. */
  keepPrevious?: boolean
}


/**
 * A read that goes through a named action rather than a statement: one the
 * server must answer itself (a count that has to match the write it guards,
 * a lookup with logic past SQL, state that lives outside the warehouse).
 * Cached like `useQuery`, so it runs again after any action and whenever the
 * provider's `version` moves, unless `live` is false.
 */
export function useActionQuery<Result = unknown>(
  name: string,
  args: Record<string, unknown> = {},
  { enabled = true, live = true, refetchInterval = false, keepPrevious = true }: UseActionQueryOptions<Result> = {},
): UseActionQueryResult<Result> {
  const { act, queryClient } = useNexus()
  const result = useTanstackQuery<Result>(
    {
      queryKey: [live ? NEXUS_QUERY_KEY : NEXUS_STATIC_QUERY_KEY, 'act', name, args],
      refetchInterval:
        typeof refetchInterval === 'function' ? (query) => refetchInterval(query.state.data) : refetchInterval,
      queryFn: async () => {
        if (!act) throw new Error(`No act() on <NexusProvider>, so "${name}" cannot run`)
        return (await act(name, args)) as Result
      },
      enabled,
      placeholderData: keepPrevious ? (previous) => previous : undefined,
    },
    queryClient,
  )
  return {
    data: result.data,
    loading: result.isPending && enabled,
    fetching: result.isFetching,
    error: result.error ? errorText(result.error) : null,
    refetch: () => void result.refetch(),
  }
}

export function errorText(error: unknown): string {
  const data = (error as { data?: unknown } | null)?.data
  if (typeof data === 'string' && data) return data
  return error instanceof Error ? error.message : String(error)
}

function tryInline(statement: string, values: SlotValues): string | undefined {
  try {
    return inlineValues(statement, values)
  } catch {
    return undefined
  }
}
