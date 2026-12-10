import { X } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '../cn'

const TONE = {
  info: 'border-border bg-muted/40 text-foreground',
  success: 'border-emerald-600/30 bg-emerald-600/5 text-emerald-700 dark:text-emerald-400',
  warning: 'border-amber-500/40 bg-amber-500/5 text-amber-800 dark:text-amber-300',
  error: 'border-destructive/40 bg-destructive/5 text-destructive',
} as const

export type NoticeProps = {
  tone?: keyof typeof TONE
  children: ReactNode
  /** Shows a close button. */
  onDismiss?: () => void
  className?: string
}

/** A line that says what just happened or what is wrong: a write's outcome, a gap in the data. */
export function Notice({ tone = 'info', children, onDismiss, className }: NoticeProps) {
  return (
    <div
      data-block="notice"
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn('flex items-start gap-2 rounded-md border px-3 py-2 text-sm', TONE[tone], className)}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss && (
        <button type="button" onClick={onDismiss} title="Dismiss" className="opacity-60 hover:opacity-100">
          <X className="size-3.5" />
        </button>
      )}
    </div>
  )
}
