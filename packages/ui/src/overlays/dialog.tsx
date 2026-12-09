import * as DialogPrimitive from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '../cn'

export type DialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  /** Under the body, aligned right: the dialog's buttons. */
  footer?: ReactNode
  /** Classes for the panel, e.g. a width: `sm:max-w-2xl`. */
  className?: string
}

/** A modal centered over the page. */
export function Dialog({ open, onOpenChange, title, description, children, footer, className }: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <DialogPrimitive.Content
          data-block="dialog"
          // Radix wires the description itself; without one, say so to skip its warning.
          {...(description == null ? { 'aria-describedby': undefined } : {})}
          className={cn(
            'bg-background fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100%-2rem)] w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-lg border shadow-lg sm:max-w-lg',
            className,
          )}
        >
          <div className="p-6 pr-12 pb-0">
            <DialogPrimitive.Title className="text-foreground font-semibold">{title}</DialogPrimitive.Title>
            {description != null && (
              <DialogPrimitive.Description className="text-muted-foreground mt-1 text-sm">
                {description}
              </DialogPrimitive.Description>
            )}
          </div>
          {children != null && <div className="p-6 pb-0">{children}</div>}
          {footer != null ? (
            <div className="flex flex-col-reverse gap-2 p-6 sm:flex-row sm:justify-end">{footer}</div>
          ) : (
            <div className="pb-6" />
          )}
          <DialogPrimitive.Close className="focus-visible:ring-ring absolute top-5 right-5 rounded-xs opacity-70 hover:opacity-100 focus-visible:ring-2 focus-visible:outline-none">
            <XIcon className="size-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
