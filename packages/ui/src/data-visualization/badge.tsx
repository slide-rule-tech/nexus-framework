import type { ReactNode } from 'react'

import { cn } from '../cn'

const VARIANT = {
  default: 'border-transparent bg-primary text-primary-foreground',
  secondary: 'border-transparent bg-secondary text-secondary-foreground',
  outline: 'text-foreground',
  destructive: 'border-transparent bg-destructive/10 text-destructive dark:bg-destructive/20',
  success: 'border-transparent bg-green-600/10 text-green-700 dark:bg-green-500/15 dark:text-green-400',
  warning: 'border-transparent bg-amber-500/15 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300',
} as const

export type BadgeProps = {
  /** The color: a status (`success`, `warning`, `destructive`) or a neutral look. Default: `default`. */
  variant?: keyof typeof VARIANT
  children?: ReactNode
  className?: string
}

/** A small rounded label: a status, a category, a count. */
export function Badge({ variant = 'default', children, className }: BadgeProps) {
  return (
    <span
      data-block="badge"
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3',
        VARIANT[variant],
        className,
      )}
    >
      {children}
    </span>
  )
}
