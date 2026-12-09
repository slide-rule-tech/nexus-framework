import type { ReactNode } from 'react'

import { cn } from '../cn'

export type PageProps = {
  title: ReactNode
  description?: ReactNode
  /** Top-right of the header. */
  actions?: ReactNode
  children?: ReactNode
  className?: string
}

/** A page's frame: its title, what it is for, and its blocks below. */
export function Page({ title, description, actions, children, className }: PageProps) {
  return (
    <div data-block="page" className={cn('container mx-auto px-4 py-8', className)}>
      <header className="mb-8 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="space-y-2">
          <h1 className="text-3xl font-bold">{title}</h1>
          {description != null && <p className="text-muted-foreground max-w-3xl">{description}</p>}
        </div>
        {actions != null && <div className="flex items-center gap-2">{actions}</div>}
      </header>
      <div className="space-y-6">{children}</div>
    </div>
  )
}
