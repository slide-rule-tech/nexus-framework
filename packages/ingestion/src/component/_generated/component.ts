/* eslint-disable */
/**
 * Generated `ComponentApi` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";

/**
 * A utility for referencing a Convex component's exposed API.
 *
 * Useful when expecting a parameter like `components.myComponent`.
 * Usage:
 * ```ts
 * async function myFunction(ctx: QueryCtx, component: ComponentApi) {
 *   return ctx.runQuery(component.someFile.someQuery, { ...args });
 * }
 * ```
 */
export type ComponentApi<Name extends string | undefined = string | undefined> =
  {
    pipelines: {
      get: FunctionReference<
        "query",
        "internal",
        { name: string },
        {
          config: any;
          createdAt: number;
          description?: string;
          id: string;
          isActive: boolean;
          models: Array<string>;
          name: string;
          namespace: string;
          pageSize?: number;
          schedule: "nightly" | "manual";
          sourceIntegration: string;
          sourceType: string;
          updatedAt: number;
          warehouseIntegration: string;
        } | null,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        {},
        Array<{
          config: any;
          createdAt: number;
          description?: string;
          id: string;
          isActive: boolean;
          models: Array<string>;
          name: string;
          namespace: string;
          pageSize?: number;
          schedule: "nightly" | "manual";
          sourceIntegration: string;
          sourceType: string;
          updatedAt: number;
          warehouseIntegration: string;
        }>,
        Name
      >;
      listCursors: FunctionReference<
        "query",
        "internal",
        { pipeline?: string },
        Array<{
          lastCompletedAt?: number;
          lastStreamRunId?: string;
          lastSyncStartedAt?: number;
          modelType: string;
          note?: string;
          origin: "seed" | "run";
          pipeline: string;
          streamId: string;
          syncToken?: string;
          updatedAt: number;
        }>,
        Name
      >;
      seedCursors: FunctionReference<
        "mutation",
        "internal",
        {
          cursors: Array<{
            lastSyncStartedAt?: number;
            modelType: string;
            note?: string;
            pipeline: string;
            streamId: string;
            syncToken?: string;
          }>;
          overwrite?: boolean;
        },
        { created: number; skipped: number; updated: number },
        Name
      >;
      setActive: FunctionReference<
        "mutation",
        "internal",
        { isActive: boolean; name: string },
        null,
        Name
      >;
      upsert: FunctionReference<
        "mutation",
        "internal",
        {
          config?: any;
          description?: string;
          isActive?: boolean;
          models: Array<string>;
          name: string;
          namespace: string;
          pageSize?: number;
          schedule?: "nightly" | "manual";
          sourceIntegration: string;
          sourceType: string;
          warehouseIntegration: string;
        },
        {
          created: boolean;
          pipeline: {
            config: any;
            createdAt: number;
            description?: string;
            id: string;
            isActive: boolean;
            models: Array<string>;
            name: string;
            namespace: string;
            pageSize?: number;
            schedule: "nightly" | "manual";
            sourceIntegration: string;
            sourceType: string;
            updatedAt: number;
            warehouseIntegration: string;
          };
        },
        Name
      >;
    };
    runs: {
      abort: FunctionReference<
        "mutation",
        "internal",
        { message: string; runId: string },
        {
          aborted: boolean;
          batches: Array<{
            batchId: string;
            completedAt?: number;
            context?: any;
            notStarted: Array<{ pipeline: string; reason: string }>;
            runs: Array<{
              completedAt?: number;
              errorMessage?: string;
              heartbeatAt: number;
              models: Array<string>;
              modelsFailed: Array<string>;
              pipeline: string;
              recordsProcessed: number;
              runId: string;
              startedAt: number;
              status: "running" | "completed" | "failed" | "cancelled";
              streamsCompleted: number;
              streamsFailed: number;
              streamsTotal: number;
              trigger: string;
            }>;
            startedAt: number;
            status: "running" | "completed";
            trigger: string;
          }>;
        },
        Name
      >;
      cancel: FunctionReference<
        "mutation",
        "internal",
        { reason?: string; runId: string },
        {
          batches: Array<{
            batchId: string;
            completedAt?: number;
            context?: any;
            notStarted: Array<{ pipeline: string; reason: string }>;
            runs: Array<{
              completedAt?: number;
              errorMessage?: string;
              heartbeatAt: number;
              models: Array<string>;
              modelsFailed: Array<string>;
              pipeline: string;
              recordsProcessed: number;
              runId: string;
              startedAt: number;
              status: "running" | "completed" | "failed" | "cancelled";
              streamsCompleted: number;
              streamsFailed: number;
              streamsTotal: number;
              trigger: string;
            }>;
            startedAt: number;
            status: "running" | "completed";
            trigger: string;
          }>;
          cancelled: boolean;
        },
        Name
      >;
      claimWork: FunctionReference<
        "mutation",
        "internal",
        { runId: string },
        | {
            kind: "stopped";
            status: "running" | "completed" | "failed" | "cancelled";
          }
        | {
            forceFullRefresh: boolean;
            kind: "discover";
            modelType: string;
            pageSize: number;
          }
        | {
            kind: "stream";
            modelType: string;
            pageSize: number;
            stream: {
              lastSyncTimestamp: number | null;
              metadata?: any;
              pageToken: string | null;
              pagesProcessed: number;
              streamId: string;
              streamRunId: string;
              syncToken: string | null;
              syncType:
                | "initial"
                | "incremental"
                | "incremental_timestamp"
                | "full_refresh";
            };
          }
        | {
            batches: Array<{
              batchId: string;
              completedAt?: number;
              context?: any;
              notStarted: Array<{ pipeline: string; reason: string }>;
              runs: Array<{
                completedAt?: number;
                errorMessage?: string;
                heartbeatAt: number;
                models: Array<string>;
                modelsFailed: Array<string>;
                pipeline: string;
                recordsProcessed: number;
                runId: string;
                startedAt: number;
                status: "running" | "completed" | "failed" | "cancelled";
                streamsCompleted: number;
                streamsFailed: number;
                streamsTotal: number;
                trigger: string;
              }>;
              startedAt: number;
              status: "running" | "completed";
              trigger: string;
            }>;
            kind: "finished";
            run: {
              completedAt?: number;
              errorMessage?: string;
              heartbeatAt: number;
              models: Array<string>;
              modelsFailed: Array<string>;
              pipeline: string;
              recordsProcessed: number;
              runId: string;
              startedAt: number;
              status: "running" | "completed" | "failed" | "cancelled";
              streamsCompleted: number;
              streamsFailed: number;
              streamsTotal: number;
              trigger: string;
            };
          },
        Name
      >;
      createBatch: FunctionReference<
        "mutation",
        "internal",
        {
          context?: any;
          notStarted: Array<{ pipeline: string; reason: string }>;
          runIds: Array<string>;
          trigger: string;
        },
        {
          batchId: string;
          completedAt?: number;
          context?: any;
          notStarted: Array<{ pipeline: string; reason: string }>;
          runs: Array<{
            completedAt?: number;
            errorMessage?: string;
            heartbeatAt: number;
            models: Array<string>;
            modelsFailed: Array<string>;
            pipeline: string;
            recordsProcessed: number;
            runId: string;
            startedAt: number;
            status: "running" | "completed" | "failed" | "cancelled";
            streamsCompleted: number;
            streamsFailed: number;
            streamsTotal: number;
            trigger: string;
          }>;
          startedAt: number;
          status: "running" | "completed";
          trigger: string;
        },
        Name
      >;
      expireStale: FunctionReference<
        "mutation",
        "internal",
        { staleMs: number },
        {
          batches: Array<{
            batchId: string;
            completedAt?: number;
            context?: any;
            notStarted: Array<{ pipeline: string; reason: string }>;
            runs: Array<{
              completedAt?: number;
              errorMessage?: string;
              heartbeatAt: number;
              models: Array<string>;
              modelsFailed: Array<string>;
              pipeline: string;
              recordsProcessed: number;
              runId: string;
              startedAt: number;
              status: "running" | "completed" | "failed" | "cancelled";
              streamsCompleted: number;
              streamsFailed: number;
              streamsTotal: number;
              trigger: string;
            }>;
            startedAt: number;
            status: "running" | "completed";
            trigger: string;
          }>;
          expired: Array<{
            completedAt?: number;
            errorMessage?: string;
            heartbeatAt: number;
            models: Array<string>;
            modelsFailed: Array<string>;
            pipeline: string;
            recordsProcessed: number;
            runId: string;
            startedAt: number;
            status: "running" | "completed" | "failed" | "cancelled";
            streamsCompleted: number;
            streamsFailed: number;
            streamsTotal: number;
            trigger: string;
          }>;
        },
        Name
      >;
      failModel: FunctionReference<
        "mutation",
        "internal",
        { message: string; modelType: string; runId: string },
        null,
        Name
      >;
      failStream: FunctionReference<
        "mutation",
        "internal",
        { message: string; streamRunId: string },
        null,
        Name
      >;
      get: FunctionReference<
        "query",
        "internal",
        { runId: string },
        {
          run: {
            completedAt?: number;
            errorMessage?: string;
            heartbeatAt: number;
            models: Array<string>;
            modelsFailed: Array<string>;
            pipeline: string;
            recordsProcessed: number;
            runId: string;
            startedAt: number;
            status: "running" | "completed" | "failed" | "cancelled";
            streamsCompleted: number;
            streamsFailed: number;
            streamsTotal: number;
            trigger: string;
          };
          streams: Array<{
            completedAt?: number;
            errorMessage?: string;
            lastSyncTimestamp?: number;
            modelType: string;
            nextSyncToken?: string;
            pagesProcessed: number;
            recordsProcessed: number;
            skippedRequests: number;
            startedAt?: number;
            status:
              "pending" | "running" | "completed" | "failed" | "cancelled";
            streamId: string;
            streamRunId: string;
            syncToken?: string;
            syncType?:
              | "initial"
              | "incremental"
              | "incremental_timestamp"
              | "full_refresh";
          }>;
        } | null,
        Name
      >;
      getBatch: FunctionReference<
        "query",
        "internal",
        { batchId: string },
        {
          batchId: string;
          completedAt?: number;
          context?: any;
          notStarted: Array<{ pipeline: string; reason: string }>;
          runs: Array<{
            completedAt?: number;
            errorMessage?: string;
            heartbeatAt: number;
            models: Array<string>;
            modelsFailed: Array<string>;
            pipeline: string;
            recordsProcessed: number;
            runId: string;
            startedAt: number;
            status: "running" | "completed" | "failed" | "cancelled";
            streamsCompleted: number;
            streamsFailed: number;
            streamsTotal: number;
            trigger: string;
          }>;
          startedAt: number;
          status: "running" | "completed";
          trigger: string;
        } | null,
        Name
      >;
      hasCompletedRun: FunctionReference<
        "query",
        "internal",
        { pipeline: string },
        boolean,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        { limit?: number; pipeline?: string },
        Array<{
          completedAt?: number;
          errorMessage?: string;
          heartbeatAt: number;
          models: Array<string>;
          modelsFailed: Array<string>;
          pipeline: string;
          recordsProcessed: number;
          runId: string;
          startedAt: number;
          status: "running" | "completed" | "failed" | "cancelled";
          streamsCompleted: number;
          streamsFailed: number;
          streamsTotal: number;
          trigger: string;
        }>,
        Name
      >;
      listErrors: FunctionReference<
        "query",
        "internal",
        { limit?: number; pipeline?: string },
        Array<{
          at: number;
          level: "run" | "model" | "stream" | "request";
          message: string;
          modelType?: string;
          pipeline: string;
          runId?: string;
          streamId?: string;
        }>,
        Name
      >;
      recordPage: FunctionReference<
        "mutation",
        "internal",
        {
          nextPageToken: string | null;
          nextSyncToken: string | null;
          recordsWritten: number;
          skippedRequests?: number;
          streamRunId: string;
          warnings?: Array<string>;
        },
        { done: boolean; stopped: boolean },
        Name
      >;
      setStreams: FunctionReference<
        "mutation",
        "internal",
        {
          modelType: string;
          runId: string;
          streams: Array<{ identifier: string; metadata?: any }>;
        },
        null,
        Name
      >;
      start: FunctionReference<
        "mutation",
        "internal",
        {
          forceFullRefresh?: boolean;
          models: Array<string>;
          pageSize: number;
          pipeline: string;
          trigger: string;
        },
        { attached: boolean; runId: string },
        Name
      >;
    };
  };
