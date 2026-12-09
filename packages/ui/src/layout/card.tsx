import type { ReactNode } from 'react'

import { cn } from '../cn'

export type CardProps = {
  title?: ReactNode
  description?: ReactNode
  /** Top-right of the header: a control or the query inspector. */
  action?: ReactNode
  children?: ReactNode
  className?: string
  /** Classes for the body. */
  contentClassName?: string
}

/** A bordered panel with an optional header. */
export function Card({ title, description, action, children, className, contentClassName }: CardProps) {
  const header = title != null || description != null || action != null
  return (
    <section
      data-block="card"
      className={cn('bg-card text-card-foreground flex flex-col gap-4 rounded-xl border py-5 shadow-sm', className)}
    >
      {header && (
        <header className="flex items-start justify-between gap-4 px-6">
          <div className="min-w-0 space-y-1">
            {title != null && <h2 className="leading-none font-semibold">{title}</h2>}
            {description != null && <p className="text-muted-foreground text-sm">{description}</p>}
          </div>
          {action != null && <div className="flex shrink-0 items-center gap-1">{action}</div>}
        </header>
      )}
      {children != null && <div className={cn('px-6', contentClassName)}>{children}</div>}
    </section>
  )
}
