import { Combobox, Input, SaveStatus, cn, type Option } from '@nexus/ui'
import { useEffect, useState } from 'react'

import { useAction } from '../hooks/hooks'

/** How long the check stays after a save. */
const SAVED_MS = 4000

function useSaved(): [boolean, () => void] {
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!saved) return
    const timer = setTimeout(() => setSaved(false), SAVED_MS)
    return () => clearTimeout(timer)
  }, [saved])
  return [saved, () => setSaved(true)]
}

export type ActionInputProps = {
  /** The action that saves the value. */
  action: string
  /** The action's arguments for a value; `null` is a cleared field. */
  args: (value: string | null) => Record<string, unknown>
  /** The saved value. When it changes (after a save, or from elsewhere) the field shows it. */
  value: string | null
  placeholder?: string
  className?: string
  /** Classes for the input. */
  inputClassName?: string
  id?: string
}

/**
 * A text field that saves through an action when it loses focus or on
 * Enter; Escape puts the saved value back. A blank field saves `null`.
 */
export function ActionInput({ action, args, value, placeholder, className, inputClassName, id }: ActionInputProps) {
  const { run, pending, error } = useAction(action)
  const [saved, markSaved] = useSaved()
  const committed = value ?? ''
  return (
    <span data-block="action-input" className={cn('flex items-center gap-1.5', className)}>
      <Input
        id={id}
        key={committed}
        defaultValue={committed}
        placeholder={placeholder}
        aria-invalid={error ? true : undefined}
        className={cn('h-8 text-xs', inputClassName)}
        onBlur={(event) => {
          const next = event.target.value.trim()
          if (next === committed) return
          run(args(next === '' ? null : next)).then(markSaved, () => undefined)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.currentTarget.value = committed
            event.currentTarget.blur()
          }
        }}
      />
      <SaveStatus pending={pending} saved={saved} error={error} />
    </span>
  )
}

export type ActionSelectProps = {
  action: string
  args: (value: string | null) => Record<string, unknown>
  /** The saved value; `null` is no value (the `none` option). */
  value: string | null
  options: ReadonlyArray<Option>
  /** An option at the top that saves `null`, such as "Default — Savings". */
  none?: string
  placeholder?: string
  searchable?: boolean
  className?: string
}

const NONE = '\u0000none'

/**
 * Pick a value and save it through an action. The pick shows at once and
 * stays until the saved value catches up, or goes back if the save fails.
 */
export function ActionSelect({ action, args, value, options, none, placeholder, searchable, className }: ActionSelectProps) {
  const { run, pending, error } = useAction(action)
  const [saved, markSaved] = useSaved()
  const [picked, setPicked] = useState<{ value: string | null } | null>(null)
  useEffect(() => setPicked(null), [value])
  const shown = picked ? picked.value : value
  const all = none === undefined ? options : [{ value: NONE, label: none }, ...options]
  return (
    <span data-block="action-select" className="flex items-center gap-1.5">
      <Combobox
        value={shown ?? (none === undefined ? null : NONE)}
        options={all}
        searchable={searchable}
        placeholder={placeholder}
        disabled={pending}
        className={cn('h-8 text-xs', className)}
        onValueChange={(next) => {
          const chosen = next === NONE ? null : next
          if (chosen === value) return
          setPicked({ value: chosen })
          run(args(chosen)).then(markSaved, () => setPicked(null))
        }}
      />
      <SaveStatus pending={pending} saved={saved} error={error} />
    </span>
  )
}
