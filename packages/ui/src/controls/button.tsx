import type { ComponentProps } from 'react'

import { cn } from '../cn'

const VARIANT = {
  default: 'bg-primary text-primary-foreground shadow-xs hover:bg-primary/90',
  secondary: 'bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80',
  outline:
    'border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50',
  ghost: 'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
  destructive: 'bg-destructive text-white shadow-xs hover:bg-destructive/90',
} as const

const SIZE = {
  default: 'h-9 px-4 py-2 has-[>svg]:px-3',
  sm: 'h-8 gap-1.5 px-3 has-[>svg]:px-2.5',
  icon: 'size-8',
} as const

export type ButtonProps = ComponentProps<'button'> & {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
}

const BASE =
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

/** A button's classes, for something that must look like one (a calendar day, a nav arrow). */
export function buttonClass({
  variant = 'default',
  size = 'default',
}: { variant?: keyof typeof VARIANT; size?: keyof typeof SIZE } = {}): string {
  return cn(BASE, VARIANT[variant], SIZE[size])
}

export function Button({ className, variant = 'default', size = 'default', type = 'button', ...props }: ButtonProps) {
  return (
    <button
      type={type}
      data-block="button"
      className={cn(BASE, VARIANT[variant], SIZE[size], className)}
      {...props}
    />
  )
}

export type LinkButtonProps = ComponentProps<'a'> & {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  /** Opens in a new tab, without the opener. */
  external?: boolean
}

/** A link drawn as a button: for "Open …" actions that go somewhere. */
export function LinkButton({ className, variant = 'outline', size = 'sm', external, ...props }: LinkButtonProps) {
  return (
    <a
      data-block="link-button"
      className={cn(BASE, VARIANT[variant], SIZE[size], className)}
      {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}
      {...props}
    />
  )
}
