# @nexus/warehouse

A Postgres warehouse behind the four-action warehouse contract the Nexus
monorepo uses — `executeQuery`, `ensureTable`, `ensureView`, `loadRows` — plus
transactional app-table writes (`applyWrites`, `upsertRows`).

Plain TypeScript over the [`pg`](https://node-postgres.com) driver. **No Convex
imports**: a Convex component cannot contain Node code, so an app mounts this
library from one `'use node'` file of its own (for example `convex/dataWarehouse.ts`).

```ts
import { getPool, executeQuery, applyWrites } from '@nexus/warehouse'

const reader = getPool(process.env.WAREHOUSE_READER_URL!, {
  searchPath: 'analytics, public',
})
const { rows, columns } = await executeQuery(reader, {
  query: 'select account_id, balance from account_balance where as_of >= @since',
  parameters: { since: '2026-01-01' },
})
```

| Export | What it does | Pool to pass |
| --- | --- | --- |
| `getPool(url, { searchPath, statementTimeoutMs, max })` | One `pg.Pool` per (connection string, options), cached for the life of the process. Every connection runs with `timezone=UTC`, `standard_conforming_strings=on`, `intervalstyle=iso_8601` and the given `search_path`, set in the startup packet. | — |
| `executeQuery(pool, { query, parameters?, allowWrites? })` | One statement → `{ rows, columns, rowCount }`. Read-only guard unless `allowWrites`. `@name` parameters. | reader (writer with `allowWrites`) |
| `ensureTable(pool, { schemaName, tableName, columns, primaryKey?, reconcile?, forceRecreate? })` | Create schema + table if missing; with `reconcile` add missing columns and relax NOT NULL. Never drops, retypes or tightens. Returns the statements run. | owner |
| `ensureView(pool, { schemaName, viewName, sql })` | `create or replace view`; drop + recreate in a transaction when the column list changed incompatibly. Body must be a SELECT. | owner |
| `loadRows(pool, { schemaName, tableName, columns, rows, mode })` | Insert rows (`append`) or replace the contents (`truncate` / `replace`), in one transaction. | writer |
| `applyWrites(pool, writes)` | A group of `upsert` / `patch` / `delete` writes in ONE transaction, in order, all or nothing. Every value is a bind parameter. | writer |
| `upsertRows(pool, { schemaName, tableName, columns, key, rows })` | Full-row upserts on `key`, one transaction. | writer |
| `assertReadOnlySql(sql)` | The read-only guard, on its own (`@nexus/warehouse/readOnly`, pure). | — |
| `sqlLiteral`, `escapeSqlString`, `stringLiteral`, `PG_TYPES`, … | Typed Postgres literals (`@nexus/warehouse/sql`, pure — safe in a browser bundle). | — |

## Roles

The library does not choose a role; the caller passes a pool. The intended
split is three connection strings:

- **reader** — every read. The database role has `SELECT` only,
  `default_transaction_read_only = on` and a 30 s `statement_timeout`.
  `assertReadOnlySql` is a second guard in front of it, not the first.
- **writer** — app-table DML (`applyWrites`, `loadRows`).
- **owner** — DDL only (`ensureTable`, `ensureView`, migrations).

## Column types

| Contract type | Postgres type | Value a write carries |
| --- | --- | --- |
| `STRING` | `text` | string |
| `INTEGER` | `bigint` | integer |
| `FLOAT` | `double precision` | finite number |
| `BOOLEAN` | `boolean` | boolean |
| `TIMESTAMP` | `timestamptz` | epoch **milliseconds** |
| `DATE` | `date` | `YYYY-MM-DD` |
| `JSON` | `jsonb` | JSON **text** |

`REQUIRED` → `not null`; `REPEATED` → an array column (`ensureTable` only).

## Result values — matching the BigQuery adapter

`executeQuery` returns rows shaped the way the monorepo's BigQuery adapter
(`convertBigQueryValue` over `@google-cloud/bigquery` 7.x) returned them, so
code written against BigQuery results keeps working. Driver type parsers are
overridden per pool; nothing is global.

| Postgres type | Returned as | BigQuery equivalent | Same? |
| --- | --- | --- | --- |
| `timestamptz` | string, ISO-8601 UTC: `2026-05-17T12:34:56.123Z`; when the value has sub-millisecond precision, nine fractional digits: `…:56.123456000Z` | `TIMESTAMP` → `BigQueryTimestamp.value` | **Exact**, including the 3-vs-9-digit rule. (Postgres stores microseconds, like BigQuery.) |
| `date` | string `2026-05-17` | `DATE` | Exact |
| `timestamp` (no zone) | string `2026-05-17T12:34:56[.ffffff]` | `DATETIME` | Exact |
| `time` | string `12:34:56[.ffffff]` | `TIME` | Exact |
| `bigint`, `integer`, `smallint` | number | `INT64` → `Number(value)` | Exact — including the loss of precision above 2^53, which BigQuery's client had too. |
| `numeric` | number (the text if it is `NaN`) | `NUMERIC` / `BIGNUMERIC` → `Number(Big)` | Exact |
| `double precision`, `real` | number | `FLOAT64` | Exact |
| `boolean` | boolean | `BOOL` | Exact |
| `text`, `varchar` | string | `STRING` | Exact |
| SQL `NULL` | `null` | `NULL` | Exact |
| `jsonb` / `json` | the **parsed** value (object, array, string, number, boolean, null) | `STRUCT` / `ARRAY` → object / array; **`JSON` → a string** | **Differs for BigQuery `JSON` columns** — see below. |
| Postgres arrays (`text[]`, `bigint[]`, …, e.g. from `array_agg`) | array, elements mapped by the rules above | `ARRAY<…>` | Exact |
| `bytea` | base64 string | `BYTES` → Node `Buffer` | Differs (a Buffer is not serialisable through Convex anyway). |
| `interval` | ISO-8601 duration string (`PT1H30M`) | `INTERVAL` → canonical string `0-0 0 1:30:0` | Differs (format). |
| `uuid` | string | — | — |

Where an exact match is impossible:

1. **`jsonb` cannot tell a BigQuery `JSON` column from a `STRUCT`/`ARRAY`.**
   The copy from BigQuery lands all three as `jsonb`. BigQuery's client
   returned `STRUCT`/`ARRAY` as objects/arrays but a `JSON` column as an
   unparsed **string**. Here every `jsonb` value comes back parsed. Code that
   did `JSON.parse(row.col)` on a bare `JSON` column must accept an object —
   or select `col::text` (the Postgres spelling of `TO_JSON_STRING(col)`),
   which returns text in both worlds. Note `jsonb::text` is normalised
   (`{"a": 1}` — a space after `:` and `,`, keys sorted by length then
   bytes, duplicate keys collapsed), not the original text.
2. **A JSON `null` inside `jsonb`** is the JS value `null`, the same as SQL
   `NULL`. BigQuery distinguished `JSON 'null'` (the string `"null"`).
3. **`STRUCT` field order.** A BigQuery STRUCT kept its declared field order;
   `jsonb` orders keys by length, then bytes.
4. **Column order and names.** `columns` is the result's field list in SELECT
   order — the same as BigQuery, and present even for an empty result (the
   BigQuery adapter returned `[]` then). Unquoted identifiers fold to **lower
   case** in Postgres: `select 1 as fooBar` yields the key `foobar`. Quote the
   alias (`as "fooBar"`) to keep the case BigQuery would have kept.
5. **Duplicate output names.** BigQuery refuses a result with two columns of
   one name; Postgres allows it and the row object keeps the last.
6. **`stats`.** The BigQuery adapter returned job statistics
   (`totalBytesProcessed`, `totalSlotMs`, `cacheHit`, `jobId`). Postgres has
   no equivalent; the app's envelope omits `stats`.
7. **`CURRENT_*` pinning.** The BigQuery adapter rewrote `CURRENT_DATE()` /
   `CURRENT_TIMESTAMP()` to UTC-midnight literals (for the result cache).
   Nothing is rewritten here: `now()` is now, and `current_date` is today in
   UTC (the session time zone).

## Named parameters

`parameters` uses BigQuery's `@name` syntax and is rewritten to `$1…$n` for
the names present in the object only, outside strings, quoted identifiers and
comments — so `@>` / `@@` operators are untouched. An array value binds as a
Postgres array: write `col = any(@ids)`, not `col in unnest(@ids)`.

## String literals

`escapeSqlString` doubles `'` and does nothing else: with
`standard_conforming_strings = on` (asserted on every connection) a backslash
and a newline are ordinary characters in a `'…'` literal. This is the opposite
of GoogleSQL (`\'`, `\\`, `\n`). A NUL character is refused — `text` cannot
store one.

## Writes

`applyWrites` builds each statement from typed columns and binds every value:

```sql
insert into finances.purchases (purchase_id, merchant, updated_at, …)
values (cast($1 as text), cast($2 as text),
        (timestamptz 'epoch' + cast($3 as bigint) * interval '1 millisecond'), …)
on conflict (purchase_id) do update set merchant = excluded.merchant, …
```

- `upsert` — every column of the table; a conflict overwrites all non-key columns.
- `patch` — only the columns carried; a conflict updates only those, an insert
  leaves the rest NULL.
- `delete` — `delete from … where key = $1`.

All statements are built before the transaction opens (a malformed write
touches nothing), then run in order inside `begin … commit`; any failure rolls
the whole group back. The key column must have a unique index (the primary
key) for `on conflict` to work.
