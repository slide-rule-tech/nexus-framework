import { isDay, type DateRange } from '@nexus/ui'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

/**
 * Page state that lives in the URL, so a link opens the page as it was left:
 * the view, the search, the picked filters, the date range.
 *
 * The URL is reached through one small adapter. Without a `UrlStateProvider`
 * the hooks read `window.location` and write with `history.replaceState`. An
 * app with a router passes its own adapter instead (the router's search
 * params and its navigate), so the router knows about every change and keeps
 * the params on its own navigations.
 */
export type UrlState = {
  /** The current search params, by name. */
  params: Readonly<Record<string, string | undefined>>
  /** Set some params (`undefined` removes one), replacing the history entry. */
  setParams: (patch: Record<string, string | undefined>) => void
  /**
   * How `usePageState` writes an object into one param. Default: JSON. An
   * app may compress, or read the links an older page wrote.
   */
  encode?: (value: Record<string, unknown>) => string
  decode?: (text: string) => Record<string, unknown> | undefined
}

const UrlStateContext = createContext<UrlState | null>(null)

export function UrlStateProvider({ value, children }: { value: UrlState; children: ReactNode }) {
  return <UrlStateContext.Provider value={value}>{children}</UrlStateContext.Provider>
}

function readLocation(): Record<string, string> {
  if (typeof window === 'undefined') return {}
  return Object.fromEntries(new URLSearchParams(window.location.search))
}

const CHANGE_EVENT = 'nexus:url-state'

/** The adapter used when the app gives none: the browser's own URL. */
function useLocationState(active: boolean): UrlState {
  const [params, setParamsState] = useState(readLocation)
  useEffect(() => {
    if (!active) return
    const sync = () => setParamsState(readLocation())
    window.addEventListener('popstate', sync)
    window.addEventListener(CHANGE_EVENT, sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener(CHANGE_EVENT, sync)
    }
  }, [active])
  const setParams = useCallback((patch: Record<string, string | undefined>) => {
    const url = new URL(window.location.href)
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) url.searchParams.delete(key)
      else url.searchParams.set(key, value)
    }
    window.history.replaceState(window.history.state, '', url)
    window.dispatchEvent(new Event(CHANGE_EVENT))
  }, [])
  return useMemo(() => ({ params, setParams }), [params, setParams])
}

/** The URL adapter in effect: the app's, or the browser's own. */
export function useUrlState(): UrlState {
  const app = useContext(UrlStateContext)
  const own = useLocationState(app === null)
  return app ?? own
}

function decodeJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/**
 * An object kept in one URL param (`state` unless named). Only the fields
 * that differ from `defaults` are written, so a page at its defaults has a
 * clean URL; a field the URL lacks, or one it cannot read, takes its default.
 * `defaults` should be a stable object (a module constant).
 */
export function usePageState<T extends Record<string, unknown>>(
  defaults: T,
  { param = 'state' }: { param?: string } = {},
): [T, (patch: Partial<T>) => void] {
  const url = useUrlState()
  const raw = url.params[param]
  const decode = url.decode ?? decodeJson
  const encode = url.encode ?? JSON.stringify
  const state = useMemo(() => {
    const read = raw ? decode(raw) : undefined
    const next = { ...defaults }
    for (const key of Object.keys(defaults) as Array<keyof T>) {
      const value = read?.[key as string]
      // Only a value of the default's own kind: an old link must not hand a
      // page a string where it expects a list.
      if (value !== undefined && sameKind(value, defaults[key])) next[key] = value as T[keyof T]
    }
    return next
    // `decode` is the adapter's and stable in practice.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, defaults])
  // Patches apply to the newest state, even from a callback made renders ago.
  const latest = useRef(state)
  latest.current = state
  const setState = useCallback(
    (patch: Partial<T>) => {
      const next: Record<string, unknown> = { ...latest.current, ...patch }
      const diff: Record<string, unknown> = {}
      for (const key of Object.keys(defaults)) {
        if (JSON.stringify(next[key]) !== JSON.stringify(defaults[key])) diff[key] = next[key]
      }
      url.setParams({ [param]: Object.keys(diff).length === 0 ? undefined : encode(diff) })
    },
    [defaults, url, param, encode],
  )
  return [state, setState]
}

function sameKind(value: unknown, reference: unknown): boolean {
  if (reference === null || reference === undefined) return true
  if (Array.isArray(reference)) return Array.isArray(value)
  if (typeof reference === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value)
  return typeof value === typeof reference
}

/**
 * A date range kept in two URL params (`rangeFrom`, `rangeTo`). Either
 * missing or malformed, the range is `defaults` (computed by the caller, so
 * "the last three months" moves with today). The third value is those
 * defaults, for a picker's Reset.
 */
export function useDateRangeState(
  defaults: DateRange,
  { fromParam = 'rangeFrom', toParam = 'rangeTo' }: { fromParam?: string; toParam?: string } = {},
): [DateRange, (range: DateRange) => void, DateRange] {
  const url = useUrlState()
  const from = url.params[fromParam]
  const to = url.params[toParam]
  // A real calendar day each (not 2026-13-01 or Feb 30), in order.
  const valid = Boolean(from && to && isDay(from) && isDay(to) && from <= to)
  const range = useMemo<DateRange>(
    () => (valid ? { from: from!, to: to! } : defaults),
    // `defaults` by content: callers compute it each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [valid, from, to, defaults.from, defaults.to],
  )
  const setRange = useCallback(
    (next: DateRange) => {
      const isDefault = next.from === defaults.from && next.to === defaults.to
      url.setParams({
        [fromParam]: isDefault ? undefined : next.from,
        [toParam]: isDefault ? undefined : next.to,
      })
    },
    [url, defaults.from, defaults.to, fromParam, toParam],
  )
  return [range, setRange, defaults]
}
