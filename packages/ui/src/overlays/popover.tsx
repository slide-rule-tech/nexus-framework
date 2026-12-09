import * as PopoverPrimitive from '@radix-ui/react-popover'
import type { ReactNode } from 'react'

import { cn } from '../cn'

export type PopoverProps = {
  /** The element that opens it: one focusable element (a button). */
  trigger: ReactNode
  children: ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  align?: 'start' | 'center' | 'end'
  className?: string
}

export function Popover({ trigger, children, open, onOpenChange, align = 'start', className }: PopoverProps) {
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={align}
          sideOffset={4}
          data-block="popover"
          className={cn(
            'bg-popover text-popover-foreground z-50 w-72 rounded-md border p-3 shadow-md outline-none',
            className,
          )}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
}
