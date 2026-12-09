# Nexus framework

Building blocks for a single-tenant data app: one client, one deployment, in
infrastructure the client owns. Each app is its own repo (its frontend, its
Convex functions, its dbt project) and uses this repo for the parts every app
needs.

**Status: early.** It is extracted from the first app built this way and is
changing quickly. Expect breaking changes, and pin a commit.

## What is here

| Path | What it is |
| --- | --- |
| [`packages/integrations`](packages/integrations) | Convex component: a registry of the external systems an app talks to and how each credential is found. Stores no secrets. |
| [`packages/ingestion`](packages/ingestion) | Convex component for pipeline state (pipelines, cursors, runs, errors), plus the sync engine, a Nango client, source handlers (Gmail, Google Workspace, Google Sheets, Notion, Tiller) and an append-only Postgres landing-table writer. |
| [`packages/warehouse`](packages/warehouse) | Postgres warehouse adapter: read-only queries, table and view management, transactional app-table writes. Plain TypeScript. |
| [`packages/org-mcp`](packages/org-mcp) | An app's MCP server: seven fixed tools (guide, read, edit, draft, write, feedback, query_warehouse), every action behind them as a capability in one of four permission classes, plus the OAuth discovery helpers for Better Auth's `mcp` plugin. |
| [`packages/query`](packages/query) | The query engine for pages: a fixed statement with named slots (`:from`) and optional clauses (`[[ and c in (:cs) ]]`), prepared into bound parameters for the warehouse (`prepare`); a statement wrapped for one view of a table, with search (over columns, or the page's own clause), filters, sort, page, count and export, everything typed or picked bound as a slot (`tableStatements`); a statement pivoted into cells, with totals, top-N and a date spine (`pivotStatement`). Plain TypeScript, no Convex, no driver. |
| [`packages/ui`](packages/ui) | Rendering blocks for pages: `Page`, `Card`, `Stat`, `Table`, `PivotGrid`, `Badge`, charts (`TimeSeriesChart`, `BarChart`, and their parts), `SearchBox`, `FilterChip`, `Pager`, `ExportButton`, `Tabs`, `Combobox`, `Button`, `Input`, `Textarea`, `Checkbox`, `DateRangePicker` (and its date helpers), `SaveStatus`, `Sheet`, `Dialog`, `Popover`, `Tooltip`, `QueryInspector`, and value formatting. Each draws what it is given and fetches nothing. React and Tailwind against the app's theme tokens; every block's root carries `data-block="<name>"`. |
| [`packages/react`](packages/react) | The blocks that talk to a backend: `NexusProvider` takes the app's `query(statement, values)` and `act(name, args)` (and optional inspector tabs, such as comments); `useQuery`, `useAction`, `useActionQuery` (a read the server answers itself), `Metric`, `DataTable`, `Chart`, `Pivot`, `ActionInput`, `ActionSelect` and `Inspector` run on them. A successful action re-runs the page's queries. Page state lives in the URL (`usePageState`, `useDateRangeState`), through the browser's location or the app's router (`UrlStateProvider`). |
| [`infra/deploy`](infra/deploy) | One deployment as one Docker Compose project: Postgres, self-hosted Convex, the frontend server, dbt. Scripts for setup, backup, restore, health checks and scheduled jobs. |
| [`tools`](tools) | `bq_to_pg.py` (BigQuery into Postgres, for migrating) and `pg_to_bq.py` (Postgres into BigQuery, for off-box backups). |

The dbt package for the shared data model is
[`dbt-nexus`](https://github.com/slide-rule-tech/dbt-nexus), which has a
Postgres dialect.

## The shape of an app

- **Postgres is the warehouse.** Source data lands in append-only tables,
  dbt models it, and the app's pages query the models with SQL. BigQuery and
  Snowflake are the planned alternatives.
- **Convex is the application server:** auth, functions, scheduled jobs, file
  storage and live updates. It holds application state, not the data the
  pages query.
- **Docker is the only host dependency.** A deployment is a folder (settings,
  data, backups) and moves between hosts by backup and restore.

## Using it

An app repo adds this repo as a git submodule, lists `framework/packages/*`
in its npm workspaces, and mounts the components in `convex/convex.config.ts`:

```ts
import { defineApp } from 'convex/server'
import ingestion from '../../framework/packages/ingestion/src/component/convex.config'
import integrations from '../../framework/packages/integrations/src/component/convex.config'

const app = defineApp()
app.use(integrations)
app.use(ingestion)
export default app
```

A Convex component cannot run Node code or read the app's environment. So the
components hold state and plain functions only; the Node parts (the Postgres
driver, Nango calls) are libraries the app calls from its own `'use node'`
files. Each package's README says what the app has to provide.

The page packages (`ui`, `react`, `query`) are consumed as TypeScript source.
The app serves `query` from one of its own functions that runs
`@nexus/query`'s `prepare` and then its warehouse read (returning the
prepared `sql` and a `warehouse` description beside the rows lets the query
inspector show them), serves `act` by mapping names to its own functions, and
lets Tailwind scan the blocks, which sit outside its `src/`:

```css
@source '../../../framework/packages/ui/src';
@source '../../../framework/packages/react/src';
```

Inside `ui` and `react` the blocks sit in the same four folders:
`data-visualization/` (figures, tables, charts: d3 for the math, React for
the SVG, Tailwind for the look; each chart is built from parts a one-off
chart can use too), `controls/` (buttons,
fields, pickers, tabs, search, filters, paging, export, date ranges),
`overlays/` (sheets, popovers, the query inspector) and `layout/` (the page,
cards). `react` also has `hooks/`: `NexusProvider`, `useQuery` and
`useAction`, the stud between the rendering blocks and the backend; its
blocks reach the server only through them. A page imports from the package,
never from a folder.

Deploying: [`infra/deploy/README.md`](infra/deploy/README.md).

## Development

```bash
npm install
npm run typecheck
npm test            # vitest: the query engine's and the charts' tests
```

Inside an app's checkout (`framework/` as a submodule), do not run
`npm install` here: a `framework/node_modules` would give the app a second
copy of React. Typecheck with the app's root install instead
(`../node_modules/.bin/tsc -p tsconfig.json --noEmit`) and run the tests with
`npx vitest run`. Refresh this repo's lock with
`npm install --package-lock-only --ignore-scripts`, then delete the
`framework/node_modules` it leaves (caches only).

## License

[Apache-2.0](LICENSE)
