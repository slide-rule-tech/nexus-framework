import type { ReactNode } from 'react'

import { cn } from '../cn'

export type Field = {
  label: ReactNode
  /** Null, undefined or '' shows the `empty` text. */
  value: ReactNode
  /** A line under the value. */
  hint?: ReactNode
  /** Spans both columns of a two-column list. */
  wide?: boolean
}

export type FieldsProps = {
  fields: ReadonlyArray<Field | null | false | undefined>
  /** Two columns from the `sm` breakpoint. Default 1. */
  columns?: 1 | 2
  /** Shown for a field with no value. Default an em dash. */
  empty?: ReactNode
  className?: string
}

/** Labelled values, read-only: a record's facts in a panel or card. A falsy entry is skipped. */
export function Fields({ fields, columns = 1, empty = '—', className }: FieldsProps) {
  return (
    <dl
      data-block="fields"
      className={cn('grid gap-x-4 gap-y-2 text-sm', columns === 2 && 'sm:grid-cols-2', className)}
    >
      {fields.filter((f): f is Field => Boolean(f)).map((field, i) => (
        <div key={i} className={cn('min-w-0', field.wide && columns === 2 && 'sm:col-span-2')}>
          <dt className="text-muted-foreground text-xs">{field.label}</dt>
          <dd className="break-words">
            {field.value === null || field.value === undefined || field.value === '' ? (
              <span className="text-muted-foreground">{empty}</span>
            ) : (
              field.value
            )}
            {field.hint && <div className="text-muted-foreground text-xs">{field.hint}</div>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export type SectionProps = {
  title: ReactNode
  /** Controls at the title's right (an Edit button). */
  action?: ReactNode
  children: ReactNode
  className?: string
}

/** A titled part of a panel or sheet. */
export function Section({ title, action, children, className }: SectionProps) {
  return (
    <section data-block="section" className={cn('space-y-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}
