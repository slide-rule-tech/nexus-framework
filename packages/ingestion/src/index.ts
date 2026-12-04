// @nexus/ingestion — the library half of the ingestion block.
//
// The other half is the Convex component in `./component` (pipelines,
// cursors, runs, errors), mounted with `app.use(ingestion)`. Everything
// exported here is plain TypeScript for the default Convex runtime; the app
// supplies the ports (`RunStatePort`, `WarehousePort`) and calls `runStep`.

export * from './types'
export {
  DEFAULT_PAGE_SIZE,
  buildSyncConfig,
  describeError,
  landedConnectionId,
  runStep,
  type BatchSummary,
  type PipelineDefinition,
  type RunStatePort,
  type RunSummary,
  type SourceIntegration,
  type StepResult,
  type StreamWork,
  type Work,
} from './engine'
export {
  LOAD_BATCH_MAX_BYTES,
  LOAD_BATCH_MAX_ROWS,
  STANDARD_TABLE_SCHEMA,
  chunkRowsForLoad,
  createLandingWriter,
  readLandedCursors,
  toJsonbText,
  transformRecords,
  type LandingRow,
  type LandingWriter,
} from './writer'
export {
  getAvailableSourceTypes,
  getModelConfig,
  getSourceConfig,
  planModels,
  registerSource,
} from './sources/registry'
export type {
  ModelConfig,
  ModelHandler,
  SourceConfig,
  SyncConfig,
} from './sources/types'
export {
  NangoRequestError,
  getNangoConnection,
  makeDirectApiRequest,
  makeNangoProxyRequest,
} from './nango/nangoAuth'
export { getNangoHost, getNangoSecretKey } from './nango/secretKey'
