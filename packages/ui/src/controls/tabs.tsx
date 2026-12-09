import * as TabsPrimitive from '@radix-ui/react-tabs'
import type { ReactNode } from 'react'

import { cn } from '../cn'

export type Tab = { key: string; label: ReactNode; content?: ReactNode }

export type TabsProps = {
  tabs: ReadonlyArray<Tab>
  value: string
  onValueChange: (key: string) => void
  className?: string
}

/**
 * A row of tabs. With `content` on each tab it also shows the active tab's
 * content; without, it is a switch (a table's views).
 */
export function Tabs({ tabs, value, onValueChange, className }: TabsProps) {
  return (
    <TabsPrimitive.Root value={value} onValueChange={onValueChange} className={cn('flex flex-col gap-3', className)}>
      <TabsPrimitive.List
        data-block="tabs"
        className="bg-muted text-muted-foreground inline-flex h-9 w-fit items-center rounded-lg p-[3px]"
      >
        {tabs.map((tab) => (
          <TabsPrimitive.Trigger
            key={tab.key}
            value={tab.key}
            className="data-[state=active]:bg-background dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground text-foreground dark:text-muted-foreground focus-visible:ring-ring/50 inline-flex h-[calc(100%-1px)] items-center gap-1.5 rounded-md border border-transparent px-3 py-1 text-sm font-medium whitespace-nowrap focus-visible:ring-[3px] focus-visible:outline-none data-[state=active]:shadow-sm"
          >
            {tab.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {tabs.map((tab) =>
        tab.content === undefined ? null : (
          <TabsPrimitive.Content key={tab.key} value={tab.key} className="outline-none">
            {tab.content}
          </TabsPrimitive.Content>
        ),
      )}
    </TabsPrimitive.Root>
  )
}
