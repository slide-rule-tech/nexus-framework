import { Check, Minus } from 'lucide-react'
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react'

import { cn } from '../cn'

export type CheckboxProps = {
  /** `'indeterminate'` shows a dash: some, not all, of a group are checked. */
  checked: boolean | 'indeterminate'
  /** Called with the new state; an indeterminate box becomes checked. */
  onCheckedChange: (checked: boolean) => void
  /** Beside the box; clicking it toggles the box. */
  label?: ReactNode
  /** A muted line under the label. */
  description?: ReactNode
  disabled?: boolean
  /** The input's `name`, for a form. */
  name?: string
  className?: string
}

/** A checkbox with an optional label and description. */
export function Checkbox({ checked, onCheckedChange, label, description, disabled, name, className }: CheckboxProps) {
  const ref = useRef<HTMLInputElement>(null)
  const id = useId()
  const indeterminate = checked === 'indeterminate'

  // `indeterminate` is a DOM property with no attribute; set it after every
  // render, since a click clears it in the browser.
  useLayoutEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate
  })

  return (
    <label
      data-block="checkbox"
      className={cn(
        'inline-flex items-start gap-2 text-sm',
        disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer',
        className,
      )}
    >
      <span className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center">
        <input
          ref={ref}
          type="checkbox"
          name={name}
          checked={checked === true}
          disabled={disabled}
          aria-describedby={description == null ? undefined : `${id}-description`}
          onChange={(event) => {
            onCheckedChange(event.target.checked)
            event.target.indeterminate = indeterminate
          }}
          className={cn(
            'peer border-input dark:bg-input/30 size-4 shrink-0 cursor-[inherit] appearance-none rounded-[4px] border bg-transparent shadow-xs outline-none',
            'checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary',
            'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
          )}
        />
        <Check
          aria-hidden
          strokeWidth={3}
          className="text-primary-foreground pointer-events-none absolute hidden size-3 peer-checked:block"
        />
        <Minus
          aria-hidden
          strokeWidth={3}
          className="text-primary-foreground pointer-events-none absolute hidden size-3 peer-indeterminate:block"
        />
      </span>
      {(label != null || description != null) && (
        <span className="grid gap-0.5 leading-snug">
          {label != null && <span className="text-foreground font-medium">{label}</span>}
          {description != null && (
            <span id={`${id}-description`} className="text-muted-foreground">
              {description}
            </span>
          )}
        </span>
      )}
    </label>
  )
}
