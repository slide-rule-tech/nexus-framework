import * as Dialog from '@radix-ui/react-dialog'
import { XIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '../cn'

export type SheetProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  /** Classes for the panel, e.g. a width: `sm:max-w-lg`. */
  className?: string
  /** Classes for the title bar. */
  headerClassName?: string
  /** Classes for the body. */
  bodyClassName?: string
}

/** A panel that slides over the page from the right. */
export function Sheet({ open, onOpenChange, title, description, children, className, headerClassName, bodyClassName }: SheetProps) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <Dialog.Content
          data-block="sheet"
          aria-describedby={description == null ? undefined : 'nexus-sheet-description'}
          className={cn(
            'bg-background fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col overflow-y-auto border-l shadow-lg sm:max-w-md',
            className,
          )}
        >
          <div className={cn('border-b p-6 pr-12', headerClassName)}>
            <Dialog.Title className="text-foreground truncate font-semibold">{title}</Dialog.Title>
            {description != null && (
              <Dialog.Description id="nexus-sheet-description" className="text-muted-foreground mt-1 text-sm">
                {description}
              </Dialog.Description>
            )}
          </div>
          <div className={cn('flex-1 p-6', bodyClassName)}>{children}</div>
          <Dialog.Close className="focus-visible:ring-ring absolute top-5 right-5 rounded-xs opacity-70 hover:opacity-100 focus-visible:ring-2 focus-visible:outline-none">
            <XIcon className="size-4" />
            <span className="sr-only">Close</span>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
