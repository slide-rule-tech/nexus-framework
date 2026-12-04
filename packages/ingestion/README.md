# @nexus/ingestion

Reads external sources into append-only landing tables in the warehouse, and
keeps track of where each stream is.

The block has two halves:

- **A Convex component** (`src/component`): the state. Pipelines, cursors,
  runs, stream runs, errors, batches. No source code, no credentials, no
  `organizationId`, no Node.
- **A library** (`src/index.ts`): the sync engine, the Nango client, the
  source handlers and the landing-table writer. Plain TypeScript for the
  default Convex runtime (`fetch`, WebCrypto; no `Buffer`, no `'use node'`).
  It never imports an app's generated API; the app passes it two ports.

A pipeline is one source integration read into one warehouse integration:
`source integration + warehouse integration + models + cursors + runs`. The
integrations themselves live in `@nexus/integrations`; this block stores only
their names.

```
app action (default runtime)
  └─ runStep ──► RunStatePort ──► ingestion component   (what to do next, record progress)
        │
        ├─ source handler ──► fetch ──► Nango proxy ──► the source API
        └─ landing writer ──► WarehousePort ──► the app's warehouse actions (Node, leaf calls)
```

## The four connections

### 1. Config in

| What | Where | Notes |
| --- | --- | --- |
| The component | `app.use(ingestion)` in `convex.config.ts` | import `packages/ingestion/src/component/convex.config` |
| Pipelines | `components.ingestion.pipelines.upsert` | `name`, `sourceIntegration`, `warehouseIntegration`, `sourceType`, `namespace` (landing schema), `models`, `config` (the source's non-secret settings), `schedule` (`nightly` \| `manual`), `pageSize` |
| Starting cursors | `components.ingestion.pipelines.seedCursors` | per `(pipeline, modelType, streamId)`: `syncToken` and/or `lastSyncStartedAt`. Existing cursors are skipped unless `overwrite` |
| Source credentials | the integrations block | the engine is handed the integration row; an `auth.kind: 'nango'` row carries `connectionId` + `providerConfigKey` |
| `NANGO_SECRET_KEY` | Convex env of the app | read by `nango/secretKey.ts` at call time. `NANGO_HOST` is optional (default `https://api.nango.dev`) |

Nothing else is configured. The component cannot read env and holds no secret.

### 2. Calls in

Component functions (call with `ctx.runQuery` / `ctx.runMutation`):

| Function | Purpose |
| --- | --- |
| `pipelines.list` / `get` / `upsert` / `setActive` | pipeline definitions |
| `pipelines.listCursors` / `seedCursors` | cursors |
| `runs.start({pipeline, trigger, models, forceFullRefresh?, pageSize})` | start a run, or attach to the pipeline's running one (`attached: true`). Throws for an unknown or paused pipeline |
| `runs.claimWork({runId})` | next unit of work + heartbeat: `discover` \| `stream` \| `finished` \| `stopped` |
| `runs.setStreams` / `failModel` / `recordPage` / `failStream` | report the outcome of a unit of work |
| `runs.cancel` / `abort` / `expireStale({staleMs})` | end a run from outside (user, engine failure, watchdog) |
| `runs.createBatch({trigger, runIds, notStarted, context?})` / `getBatch` | group runs; the batch completes when all its runs are terminal |
| `runs.list` / `get` / `listErrors` / `hasCompletedRun` | read state |

Library functions (import from `@nexus/ingestion`):

| Function | Purpose |
| --- | --- |
| `runStep({runId, pipeline, integration, warehouseId, state, warehouse, budgetMs})` | work a run until it finishes or the budget is spent. Returns `continue` \| `finished` \| `stopped` |
| `planModels({sourceType, pipelineModels, requested?, hasCompletedRun, forceFullRefresh})` | the models a run syncs, in execution order |
| `createLandingWriter(warehouse)` / `transformRecords` / `chunkRowsForLoad` / `STANDARD_TABLE_SCHEMA` | the writer |
| `readLandedCursors` | newest value of a `_raw_record` field per stream, for seeding cursors from landed rows |
| `makeNangoProxyRequest` / `getNangoConnection` | the Nango REST client |

The app implements two ports:

```ts
interface WarehousePort {
  executeQuery({ query, parameters }): Promise<{ data, columns, rowCount }>  // @name parameters
  ensureTable({ schemaName, tableName, columns, reconcile }): Promise<unknown>
  loadRows({ schemaName, tableName, columns, rows }): Promise<{ rowsLoaded: number }>  // append
}
interface RunStatePort { claimWork, setStreams, failModel, recordPage, failStream }  // the component's runs.*
```

A typical mount is one default-runtime action:

```ts
const result = await runStep({ runId, pipeline, integration, warehouseId,
  state: statePort(ctx), warehouse: warehousePort(ctx), budgetMs: 4 * 60_000 })
if (result.kind === 'continue') await ctx.scheduler.runAfter(0, internal.ingestion.run.step, { runId })
```

All progress is in the component, so any step can resume any run.

### 3. Events out

The block has no callbacks. Events are **return values** of the calls that
cause them:

| Event | Where it appears |
| --- | --- |
| A run finished | `runStep` returns `{kind: 'finished', run, batches}` |
| A batch finished | `batches` on `runStep`'s `finished` result, and on the results of `runs.cancel`, `runs.abort`, `runs.expireStale`, and `runs.createBatch` (when every run was already terminal) |
| Something went wrong | rows in the `errors` table (`runs.listErrors`), level `run` \| `model` \| `stream` \| `request` |

Each batch is reported exactly once, by the mutation that closed it. A batch
summary carries the `context` the app attached at `createBatch`, so the app can
decide what to do without keeping its own record (an app can use it to
queue a dbt build).

Rows written to the warehouse are the other output. Every landing table has
the same seven columns and is append-only:

| Column | Type | Value |
| --- | --- | --- |
| `_ingested_at` | timestamptz | one value per page written |
| `_connection_id` | text | the Nango connection id of the source integration |
| `_stream_id` | text | the stream (a mailbox, a database id, `default`) |
| `_raw_record` | jsonb | the source record. NUL characters are stripped |
| `_sync_id` | text | the stream run that wrote the row |
| `_account` | text | `streamMetadata.userEmail`, when the stream has one |
| `_sync_metadata` | jsonb | unused by the ported sources (always null) |

A replayed page appends the same records with a newer `_ingested_at`;
downstream models keep the latest row per key.

### 4. Extensions in

- **A new source type**: `registerSource(sourceType, sourceConfig)` before the
  engine runs (module scope of the app file that calls `runStep`).
- **A different warehouse**: implement `WarehousePort`. The writer only needs
  create-if-missing, append and one parameterised read.
- **A different credential store**: handlers call `makeNangoProxyRequest`. A
  source that does not use Nango makes its own `fetch` calls from its handler;
  `runStep` accepts any integration row.

## Adding a source

1. Create `src/sources/<name>/config.ts` exporting a `SourceConfig`:
   `{ sourceType, models: [{ modelType, executionOrder, handler, isStreamable? }] }`.
2. Write one `ModelHandler` per model (`src/sources/types.ts`):
   - `tableName` (or `tableNameForStream`) — the landing table.
   - `discoverStreams?({ctx, syncConfig})` — return `[{streamIdentifier, streamMetadata}]`.
     Omit it for a single `default` stream.
   - `fetchRecords({ctx, syncConfig, stream, pageToken, syncToken, lastSyncTimestamp, limit})`
     — return `{records, nextPageToken, nextSyncToken, hasMore}`. Use
     `syncToken` when the source has a cursor, `lastSyncTimestamp` otherwise.
     Return `nextPageToken: null` on the last page.
   - `ctx.warehouse` is available for models that read landed rows.
3. Rules for handler code: default runtime only (no `Buffer`, no Node
   built-ins, no `'use node'`); use `lib/bytes.ts` for base64 and UTF-8; throw
   errors with the HTTP status in the message (`status=401`) so the engine can
   tell a permanent failure from a transient one.
4. Add it to `src/sources/registry.ts`, or call `registerSource` from the app.
5. In the app: add an integration row for the credential, a pipeline naming it,
   and run it by hand once.

## Semantics worth knowing

- **One live run per pipeline.** `runs.start` attaches to a running run.
- **Cursors move only when a stream completes.** A failed, cancelled or expired
  stream starts from the same cursor next time. `syncToken` keeps the previous
  value when a run reports none; numeric tokens keep the maximum across pages.
- **Sync type** per stream: `incremental` (token), `incremental_timestamp`
  (no token, a previous completed sync), `initial` (neither), `full_refresh`
  (`forceFullRefresh`, both ignored).
- **Failure isolation.** A page is tried three times (once for 400/401/403/404
  and credential errors). A failed stream fails its model and the run; other
  streams and models still run.
- **Limits.** 1,000 pages per stream run. Writes are chunked at 2,000 rows or
  3 MiB per `loadRows` call.
- **Models and streams run sequentially**, models in `executionOrder`.
- **An empty page with a `nextPageToken` continues**; only a null token ends a
  stream.
