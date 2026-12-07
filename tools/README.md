# tools

## pg_to_bq.py

The reverse of `bq_to_pg.py`, used as the off-box backup of a self-hosted
deployment (`infra/deploy/backup.sh` runs it when `BQ_BACKUP_PROJECT` is set).
For each Postgres schema it writes one BigQuery dataset named
`<prefix><schema>`. It **only ever writes datasets carrying the prefix**
(`--dataset-prefix` is required and must be non-empty), plus
`<prefix>meta.backup_log`; it never touches any other dataset.

For each table it:

1. reads the rows in one read-only, repeatable-read transaction and writes
   them as gzipped newline-delimited JSON to a temp file (the table is never
   in memory);
2. loads the file with `WRITE_TRUNCATE`, so the BigQuery table is replaced
   and BigQuery time travel keeps the previous version for seven days;
3. compares BigQuery's row count with the number of rows exported.

Every run appends one row per table to `<prefix>meta.backup_log` (`run_at`,
`schema`, `table`, `pg_rows`, `bq_rows`, `seconds`, `ok`, `error`). Exit code
is non-zero if any table failed or its counts differ. `infra/deploy/verify.sh`
reads the newest run from that table.

```bash
export PGHOST=127.0.0.1 PGPORT=15432 PGDATABASE=warehouse PGUSER=postgres PGPASSWORD=...
.venv/bin/python tools/pg_to_bq.py --project my-project --keyfile ~/keys/sa.json \
    --schemas finances,tiller,notion --dataset-prefix selfhosted_backup_ --jobs 6
```

Restore (into an empty database or one without those schemas) is
`bq_to_pg.py` with `--strip-dataset-prefix`, which maps dataset
`selfhosted_backup_tiller` back to schema `tiller`:

```bash
.venv/bin/python tools/bq_to_pg.py --project my-project --keyfile ~/keys/sa.json \
    --datasets selfhosted_backup_finances,selfhosted_backup_tiller \
    --strip-dataset-prefix selfhosted_backup_ --jobs 6
```

Rehearsed on a real deployment (10 schemas, 721 tables, 2.6 million rows):
the copy restored into a scratch database matched the live warehouse on a
per-row checksum of every table.

### Type mapping (Postgres -> BigQuery -> restored Postgres)

| Postgres | BigQuery | restored as |
| --- | --- | --- |
| text, varchar, char | STRING | text |
| smallint, integer, bigint | INT64 | bigint |
| real, double precision | FLOAT64 | double precision |
| numeric | BIGNUMERIC | numeric |
| boolean | BOOL | boolean |
| timestamptz | TIMESTAMP | timestamptz |
| timestamp | DATETIME | timestamp |
| date | DATE | date |
| time | TIME | time |
| bytea | BYTES | bytea |
| json, jsonb | JSON | jsonb |
| uuid, and any other type (arrays, enums, interval, timetz, ...) | STRING (the value's Postgres text form) | text |

SQL NULL stays NULL, and a jsonb value that is the JSON `null` stays JSON
`null` (the two are kept apart: a NULL column is left out of the exported
row, a JSON `null` is written as `null`).

### Known conversions (not exact)

Every column type in the current deployment (text, bigint, double precision,
boolean, timestamptz, date, bytea, jsonb) round-trips exactly. These do not:

- **Type widening:** smallint and integer come back as bigint, real as double
  precision, varchar/char/uuid/arrays/enums/other types as text. Values are
  kept; the column type is not.
- **numeric** loses its declared precision/scale and trailing zeros (`1.50`
  comes back as `1.5`). Values beyond BIGNUMERIC's range (38 digits after the
  point) make the table's load fail rather than round.
- **json** comes back as jsonb (key order, duplicate keys and whitespace are
  not kept); jsonb numbers pass through BigQuery's JSON type, so a number
  that does not fit an int64 or a double may change.
- **Values BigQuery cannot hold** (`infinity` timestamps, dates outside years
  1 to 9999) fail that table's load and are reported; nothing is silently
  changed.
- **Table metadata is not copied**: indexes, primary keys, defaults,
  constraints, comments, grants, views and functions. The local `pg_dump`
  snapshot keeps all of that.
- A table dropped from Postgres stays in BigQuery until removed by hand.

## bq_to_pg.py

Copies BigQuery tables into Postgres, one Postgres schema per BigQuery dataset.
BigQuery is only read (table metadata, row reads, `SELECT` for row counts and
for views). Nothing is created, changed or exported there.

For each table it:

1. reads the BigQuery schema and creates the Postgres table (identifiers are
   always quoted, so names are preserved exactly, including case);
2. streams rows in Arrow batches and writes them with `COPY` — the whole table
   is never in memory;
3. compares the Postgres row count with BigQuery's;
4. records the result in `_migration.bq_copy_log`.

Each table loads in a single transaction: an interrupted run leaves no partial
tables. Rerunning skips every table whose row count already matches, so the
tool is safe to rerun until the summary is clean. `--replace` reloads
regardless (use it when rows changed but the count did not).

### Run

```bash
python3.13 -m venv .venv
.venv/bin/pip install google-cloud-bigquery google-cloud-bigquery-storage pyarrow 'psycopg[binary]'

export PGHOST=127.0.0.1 PGPORT=25432 PGDATABASE=warehouse PGUSER=warehouse_owner PGPASSWORD=...

# whole datasets
.venv/bin/python tools/bq_to_pg.py --project my-project --keyfile ~/keys/sa.json \
    --datasets tiller,notion

# individual tables, and see what would happen first
.venv/bin/python tools/bq_to_pg.py --project my-project --keyfile ~/keys/sa.json \
    --tables os_nexus.notifications,os_nexus.model_syncs --dry-run

# a dbt output dataset, views included, as a stand-in until dbt builds on Postgres
.venv/bin/python tools/bq_to_pg.py --project my-project --keyfile ~/keys/sa.json \
    --datasets my_project_prod --views materialize --jobs 8
```

| Option | Meaning |
| --- | --- |
| `--project` | BigQuery project id |
| `--keyfile` | service-account JSON (default: application default credentials) |
| `--datasets a,b` | every table in these datasets |
| `--all-sources` | every dataset whose name does not match `--exclude-datasets` (default skips `*_prod`, `*_dev`, `*_development`, `*_demo`, `*_staging` and anything suffixed to those) |
| `--tables ds.t,...` | individual tables; a view named here is always materialized |
| `--views skip\|materialize` | views found through `--datasets` / `--all-sources`: skipped by default |
| `--pg-dsn` | Postgres DSN or URI; otherwise the `PG*` environment variables |
| `--schema-prefix` | prefix for the Postgres schema (default none: `tiller` -> `tiller`) |
| `--replace` | drop and reload even when the row count already matches |
| `--dry-run` | print what would be copied or skipped; writes nothing |
| `--jobs N` | tables copied in parallel (default 4) |
| `--read-api auto\|storage\|rest` | `auto` uses the Storage Read API and falls back to REST paging when the credentials lack `bigquery.readsessions.create` |

Exit code is non-zero if any table errored or its row count does not match.

### Manifest

`_migration.bq_copy_log`, one row per `(dataset, "table")`, upserted on each
run: `pg_schema`, `bq_type` (`TABLE` / `VIEW` / ...), `bq_rows`, `pg_rows`,
`columns` (jsonb list of `{name, bq_type, pg_type}`), `nul_values_stripped`,
`status` (`copied`, `skipped`, `mismatch`, `error`), `started_at`,
`finished_at`, `notes`. A later skip does not overwrite the record of the copy
that loaded the table.

```sql
-- every column whose SQL has to change because it became jsonb
select dataset, "table", c->>'name' as column_name, c->>'bq_type' as bq_type
from _migration.bq_copy_log, jsonb_array_elements(columns) c
where c->>'pg_type' = 'jsonb';
```

### Type mapping

| BigQuery | Postgres |
| --- | --- |
| STRING | text |
| INT64 | bigint |
| FLOAT64 | double precision |
| NUMERIC, BIGNUMERIC | numeric |
| BOOL | boolean |
| TIMESTAMP | timestamptz |
| DATETIME | timestamp |
| DATE | date |
| TIME | time |
| BYTES | bytea |
| JSON | jsonb |
| STRUCT / RECORD | jsonb (object keyed by field name) |
| ARRAY (any REPEATED field) | jsonb (array) |
| GEOGRAPHY | text (WKT) |
| anything else (INTERVAL, RANGE) | text, with a note in the manifest |

NULLs are preserved. An empty ARRAY arrives as `[]` — BigQuery does not store
NULL arrays, so there is no NULL to preserve there.

### Known lossy conversions

- **NUL bytes.** Postgres text and jsonb cannot hold `\x00`. They are removed
  from STRING values, from strings inside STRUCT/ARRAY, and `\u0000` escapes
  are removed from JSON. The number of values touched is in the manifest
  (`nul_values_stripped`, per-column detail in `notes`).
- **JSON -> jsonb** does not keep key order, duplicate keys (last wins) or
  insignificant whitespace, and numbers follow Postgres `numeric` rules.
- **Inside STRUCT / ARRAY -> jsonb** the scalar types are gone: TIMESTAMP,
  DATETIME, DATE and TIME become ISO-8601 strings; BYTES becomes base64;
  NUMERIC becomes a JSON number when that is exact and a string otherwise;
  NaN and +/-Infinity become strings. Nested JSON values are embedded as JSON,
  not as strings.
- **GEOGRAPHY** is kept as WKT text; there is no PostGIS type.
- **Table metadata is not copied**: partitioning, clustering, descriptions,
  NOT NULL (`REQUIRED`) modes, primary keys, column defaults, policy tags. No
  indexes are created.
- **Views** are copied as plain tables holding the rows the view returned at
  copy time; the view definition is not translated.
- **Names longer than 63 bytes** are refused rather than truncated.
- **Mixed-case names** are kept as they are in BigQuery, so they need double
  quotes in Postgres (`select * from ifc."IfcWall"`). BigQuery resolves
  dataset-qualified table names case-sensitively and column names
  case-insensitively; Postgres folds every unquoted name to lower case.
- Row counts are compared after the copy; a source table that is being written
  during the copy can still differ in content. The tool re-counts BigQuery when
  the numbers disagree and reports `mismatch` if they still do.

## nango_env.py

Sets up a Nango environment for one app from a declared list of integrations
(OAuth client credentials copied from another environment or a secrets file),
imports existing connections under the same ids (refresh tokens included), and
makes Connect links for the ones a person has to sign in to again. Dry run
unless `--apply`; keys come from files. See the docstring.
