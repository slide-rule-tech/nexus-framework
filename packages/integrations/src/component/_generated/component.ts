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
    lib: {
      get: FunctionReference<
        "query",
        "internal",
        { name: string },
        {
          auth:
            | { envVar: string; kind: "env" }
            | { connectionId: string; kind: "nango"; providerConfigKey: string }
            | { kind: "machine" };
          createdAt: number;
          id: string;
          name: string;
          settings: any;
          status: "active" | "disabled" | "error";
          type: string;
          updatedAt: number;
        } | null,
        Name
      >;
      list: FunctionReference<
        "query",
        "internal",
        { type?: string },
        Array<{
          auth:
            | { envVar: string; kind: "env" }
            | { connectionId: string; kind: "nango"; providerConfigKey: string }
            | { kind: "machine" };
          createdAt: number;
          id: string;
          name: string;
          settings: any;
          status: "active" | "disabled" | "error";
          type: string;
          updatedAt: number;
        }>,
        Name
      >;
      remove: FunctionReference<
        "mutation",
        "internal",
        { name: string },
        boolean,
        Name
      >;
      setStatus: FunctionReference<
        "mutation",
        "internal",
        { name: string; status: "active" | "disabled" | "error" },
        null,
        Name
      >;
      upsert: FunctionReference<
        "mutation",
        "internal",
        {
          auth:
            | { envVar: string; kind: "env" }
            | { connectionId: string; kind: "nango"; providerConfigKey: string }
            | { kind: "machine" };
          name: string;
          settings?: any;
          status?: "active" | "disabled" | "error";
          type: string;
        },
        {
          auth:
            | { envVar: string; kind: "env" }
            | { connectionId: string; kind: "nango"; providerConfigKey: string }
            | { kind: "machine" };
          createdAt: number;
          id: string;
          name: string;
          settings: any;
          status: "active" | "disabled" | "error";
          type: string;
          updatedAt: number;
        },
        Name
      >;
    };
  };
