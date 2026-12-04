// The source registry: which models a source type has, and their handlers.
//
// Ported from the monorepo's registry, reduced to the five source types this
// tenant uses. An app can add its own with `registerSource` before it runs
// the engine (see README: "extensions in").

import { gmailSourceConfig } from './gmail/config'
import { googleSheetsSourceConfig } from './google_sheets/config'
import { googleWorkspaceSourceConfig } from './google_workspace/config'
import { notionSourceConfig } from './notion/config'
import { tillerSourceConfig } from './tiller/config'
import type { ModelConfig, SourceConfig } from './types'

const sourceRegistry: Record<string, SourceConfig> = {
  // A mailbox reached through its own OAuth grant. `google-mail` is the Nango
  // integration id; both names resolve to the same source.
  gmail: gmailSourceConfig,
  'google-mail': gmailSourceConfig,
  // A Workspace domain reached through a service account with domain-wide
  // delegation.
  'google-workspace': googleWorkspaceSourceConfig,
  'google-service-account': googleWorkspaceSourceConfig,
  notion: notionSourceConfig,
  // One spreadsheet per source; its tabs are streams.
  'google-sheet': googleSheetsSourceConfig,
  // The Tiller spreadsheet: four known tabs, one model each.
  tiller: tillerSourceConfig,
}

/** Add (or replace) a source type. */
export function registerSource(sourceType: string, config: SourceConfig): void {
  sourceRegistry[sourceType] = config
}

export function getSourceConfig(sourceType: string): SourceConfig {
  const config = sourceRegistry[sourceType]
  if (!config) {
    throw new Error(
      `Unknown source type "${sourceType}". Known: ${Object.keys(sourceRegistry).sort().join(', ')}`,
    )
  }
  return config
}

export function getAvailableSourceTypes(): Array<string> {
  return Object.keys(sourceRegistry).sort()
}

export function getModelConfig({
  sourceType,
  modelType,
}: {
  sourceType: string
  modelType: string
}): ModelConfig {
  const model = getSourceConfig(sourceType).models.find(
    (m) => m.modelType === modelType,
  )
  if (!model) {
    throw new Error(
      `Source type "${sourceType}" has no model "${modelType}". Its models: ${getSourceConfig(
        sourceType,
      )
        .models.map((m) => m.modelType)
        .join(', ')}`,
    )
  }
  return model
}

/**
 * The models a run should sync, in execution order.
 *
 * `requested` narrows the pipeline's own list (a manual run of one model).
 * A model marked `isFullRefreshOnly` is skipped once the pipeline has
 * completed a run, unless the run forces a full refresh — the monorepo's
 * `filterModelsForSync`. Unknown model names throw, naming the valid ones.
 */
export function planModels({
  sourceType,
  pipelineModels,
  requested,
  hasCompletedRun,
  forceFullRefresh,
}: {
  sourceType: string
  pipelineModels: ReadonlyArray<string>
  requested?: ReadonlyArray<string>
  hasCompletedRun: boolean
  forceFullRefresh: boolean
}): Array<string> {
  const wanted = requested && requested.length > 0 ? requested : pipelineModels
  const configs = [...new Set(wanted)].map((modelType) =>
    getModelConfig({ sourceType, modelType }),
  )
  return configs
    .filter(
      (m) => forceFullRefresh || !hasCompletedRun || m.isFullRefreshOnly !== true,
    )
    .sort((a, b) => a.executionOrder - b.executionOrder)
    .map((m) => m.modelType)
}
