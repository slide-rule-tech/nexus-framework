import { QueryInspector, type InspectedQuery } from '@nexus/ui'

import { useNexus } from '../hooks/provider'

export type InspectorProps = {
  /** The block's id: what the app's own tabs (comments) key on. */
  id?: string
  queries: ReadonlyArray<InspectedQuery>
}

/** The query inspector, with the tabs the app adds through `<NexusProvider inspectorTabs>`. */
export function Inspector({ id, queries }: InspectorProps) {
  const { inspectorTabs } = useNexus()
  const extra = id && inspectorTabs ? inspectorTabs(id) : null
  return (
    <QueryInspector
      queries={queries}
      tabs={extra?.tabs}
      commentsTab={extra?.button}
      anchorId={id}
      openTab={extra?.open ? extra.button : undefined}
    />
  )
}
