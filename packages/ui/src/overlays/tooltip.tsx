import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import type { ReactNode } from 'react'

export type TooltipProps = {
  /** What the tooltip says. */
  content: ReactNode
  /** The trigger: one focusable element (a button), so keyboard focus opens it too. */
  children: ReactNode
  /** Which side of the trigger it opens on. Default: `top`. */
  side?: 'top' | 'right' | 'bottom' | 'left'
}

/** A short label shown on hover and on keyboard focus. */
export function Tooltip({ content, children, side = 'top' }: TooltipProps) {
  return (
    <TooltipPrimitive.Provider delayDuration={200}>
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={side}
            sideOffset={4}
            collisionPadding={8}
            data-block="tooltip"
            className="bg-foreground text-background z-50 max-w-xs rounded-md px-3 py-1.5 text-xs text-balance"
          >
            {content}
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    </TooltipPrimitive.Provider>
  )
}
