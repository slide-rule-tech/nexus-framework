#!/usr/bin/env python3
"""Copy BigQuery tables into Postgres.

Reads each table with the BigQuery Storage API (Arrow record batches, streamed)
and writes it with Postgres COPY. BigQuery is only ever read: tables.get,
Storage read sessions, and SELECT queries (row counts; SELECT * for views).

See tools/README.md for the type mapping and the lossy conversions.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import decimal
import json
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field

import psycopg
from psycopg import sql
from google.cloud import bigquery
from google.cloud import bigquery_storage
from google.oauth2 import service_account

# --------------------------------------------------------------------------
# Type mapping
# --------------------------------------------------------------------------

SCALAR_TYPES = {
    "STRING": "text",
    "INT64": "bigint",
    "INTEGER": "bigint",
    "FLOAT64": "double precision",
    "FLOAT": "double precision",
    "NUMERIC": "numeric",
    "BIGNUMERIC": "numeric",
    "BOOL": "boolean",
    "BOOLEAN": "boolean",
    "TIMESTAMP": "timestamptz",
    "DATETIME": "timestamp",
    "DATE": "date",
    "TIME": "time",
    "BYTES": "bytea",
    "JSON": "jsonb",
    "GEOGRAPHY": "text",
}
NESTED_TYPES = {"RECORD", "STRUCT"}

# Dataset names that --all-sources leaves out: dbt output and non-prod copies.
DEFAULT_EXCLUDE = r"(_prod|_production|_dev|_development|_demo|_staging)(_|$)"

PG_IDENT_MAX = 63
PLAIN_IDENT = re.compile(r"^[a-z_][a-z0-9_]*$")
# A \u0000 escape inside JSON text: an odd number of backslashes before u0000.
JSON_NUL = re.compile(r"(?<!\\)((?:\\\\)*)\\u0000")

MANIFEST_SCHEMA = "_migration"
MANIFEST_TABLE = "bq_copy_log"


def pg_type(f: bigquery.SchemaField) -> tuple[str, str | None]:
    """Postgres type for a BigQuery field, plus a note when the mapping is lossy."""
    if f.mode == "REPEATED":
        return "jsonb", f"ARRAY<{f.field_type}> -> jsonb"
    t = f.field_type.upper()
    if t in NESTED_TYPES:
        return "jsonb", "STRUCT -> jsonb"
    if t in SCALAR_TYPES:
        return SCALAR_TYPES[t], None
    # INTERVAL, RANGE<...>, anything newer: keep the value, lose the type.
    return "text", f"{t} has no mapping -> text"


def needs_quoting(name: str) -> bool:
    return not PLAIN_IDENT.match(name)


# --------------------------------------------------------------------------
# Value conversion
# --------------------------------------------------------------------------


class Counters:
    def __init__(self) -> None:
        self.nul_values = 0  # values that had at least one NUL removed
        self.nul_columns: dict[str, int] = {}

    def hit(self, column: str, n: int = 1) -> None:
        self.nul_values += n
        self.nul_columns[column] = self.nul_columns.get(column, 0) + n


def _json_number(d: decimal.Decimal):
    """A Decimal as a JSON value without silently rounding it."""
    if d == d.to_integral_value():
        return int(d)
    f = float(d)
    if decimal.Decimal(repr(f)) == d:
        return f
    return str(d)


def make_jsonable(f: bigquery.SchemaField, column: str, counters: Counters, *, element: bool = False):
    """Converter python-value -> JSON-serialisable value for one (nested) field."""
    if f.mode == "REPEATED" and not element:
        inner = make_jsonable(f, column, counters, element=True)
        return lambda v: None if v is None else [inner(x) for x in v]
    t = f.field_type.upper()
    if t in NESTED_TYPES:
        subs = [(s.name, make_jsonable(s, column, counters)) for s in f.fields]

        def conv_struct(v):
            if v is None:
                return None
            return {name: fn(v.get(name)) for name, fn in subs}

        return conv_struct
    if t == "STRING" or t == "GEOGRAPHY":

        def conv_str(v):
            if v is not None and "\x00" in v:
                counters.hit(column)
                return v.replace("\x00", "")
            return v

        return conv_str
    if t == "JSON":

        def conv_json(v):
            if isinstance(v, str):
                if "\\u0000" in v:
                    v2 = JSON_NUL.sub(r"\1", v)
                    if v2 != v:
                        counters.hit(column)
                        v = v2
                return json.loads(v)
            return v

        return conv_json
    if t in ("NUMERIC", "BIGNUMERIC"):
        return lambda v: None if v is None else _json_number(v)
    if t in ("FLOAT64", "FLOAT"):
        # JSON has no NaN/Infinity; keep them as strings.
        return lambda v: v if v is None or math.isfinite(v) else str(v)
    if t == "BYTES":
        return lambda v: None if v is None else base64.b64encode(v).decode("ascii")
    if t in ("TIMESTAMP", "DATETIME", "DATE", "TIME"):
        return lambda v: None if v is None else v.isoformat()
    if t in ("INT64", "INTEGER", "BOOL", "BOOLEAN"):
        return lambda v: v
    return lambda v: None if v is None else str(v)


def make_column_converter(f: bigquery.SchemaField, counters: Counters):
    """Converter list-of-python-values -> list ready for COPY, or None for pass-through."""
    name = f.name
    t = f.field_type.upper()
    if f.mode == "REPEATED" or t in NESTED_TYPES:
        fn = make_jsonable(f, name, counters)

        def conv_nested(values):
            return [None if v is None else json.dumps(fn(v), ensure_ascii=False) for v in values]

        return conv_nested
    if t == "JSON":

        def conv_json(values):
            out = []
            for v in values:
                if v is None:
                    out.append(None)
                    continue
                if not isinstance(v, str):
                    v = json.dumps(v, ensure_ascii=False)
                if "\\u0000" in v:
                    v2 = JSON_NUL.sub(r"\1", v)
                    if v2 != v:
                        counters.hit(name)
                        v = v2
                if "\x00" in v:
                    counters.hit(name)
                    v = v.replace("\x00", "")
                out.append(v)
            return out

        return conv_json
    if t in ("STRING", "GEOGRAPHY"):

        def conv_text(values):
            for i, v in enumerate(values):
                if v is not None and "\x00" in v:
                    values[i] = v.replace("\x00", "")
                    counters.hit(name)
            return values

        return conv_text
    if t in SCALAR_TYPES:
        return None
    return lambda values: [None if v is None else str(v) for v in values]


# --------------------------------------------------------------------------
# Postgres
# --------------------------------------------------------------------------

_schema_lock = threading.Lock()


def pg_connect(dsn: str | None) -> psycopg.Connection:
    return psycopg.connect(dsn or "", autocommit=False)


def ensure_manifest(conn: psycopg.Connection) -> None:
    with conn.cursor() as cur:
        cur.execute(sql.SQL("create schema if not exists {}").format(sql.Identifier(MANIFEST_SCHEMA)))
        cur.execute(
            sql.SQL(
                """
                create table if not exists {}.{} (
                    dataset      text not null,
                    "table"      text not null,
                    pg_schema    text not null,
                    bq_type      text,
                    bq_rows      bigint,
                    pg_rows      bigint,
                    columns      jsonb,
                    nul_values_stripped bigint not null default 0,
                    status       text not null,
                    started_at   timestamptz,
                    finished_at  timestamptz,
                    notes        text,
                    primary key (dataset, "table")
                )
                """
            ).format(sql.Identifier(MANIFEST_SCHEMA), sql.Identifier(MANIFEST_TABLE))
        )
    conn.commit()


def ensure_schema(conn: psycopg.Connection, schema: str) -> None:
    with _schema_lock:
        with conn.cursor() as cur:
            cur.execute(sql.SQL("create schema if not exists {}").format(sql.Identifier(schema)))
        conn.commit()


def pg_count(conn: psycopg.Connection, schema: str, table: str) -> int | None:
    with conn.cursor() as cur:
        cur.execute("select to_regclass(%s)", (sql.Identifier(schema, table).as_string(conn),))
        if cur.fetchone()[0] is None:
            conn.rollback()
            return None
        cur.execute(sql.SQL("select count(*) from {}").format(sql.Identifier(schema, table)))
        n = cur.fetchone()[0]
    conn.rollback()
    return n


def write_manifest(conn: psycopg.Connection, r: "Result") -> None:
    with conn.cursor() as cur:
        cur.execute(
            sql.SQL(
                """
                insert into {}.{} (dataset, "table", pg_schema, bq_type, bq_rows, pg_rows, columns,
                                   nul_values_stripped, status, started_at, finished_at, notes)
                values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                on conflict (dataset, "table") do update set
                    pg_schema = excluded.pg_schema, bq_type = excluded.bq_type,
                    bq_rows = excluded.bq_rows, pg_rows = excluded.pg_rows, columns = excluded.columns,
                    nul_values_stripped = excluded.nul_values_stripped, status = excluded.status,
                    started_at = excluded.started_at, finished_at = excluded.finished_at,
                    notes = excluded.notes
                -- A skip re-verifies the counts but keeps the record of the real copy
                -- (its timings, NUL counts and notes).
                where excluded.status <> 'skipped' or {}.status not in ('copied', 'skipped')
                """
            ).format(
                sql.Identifier(MANIFEST_SCHEMA), sql.Identifier(MANIFEST_TABLE), sql.Identifier(MANIFEST_TABLE)
            ),
            (
                r.dataset,
                r.table,
                r.pg_schema,
                r.bq_type,
                r.bq_rows,
                r.pg_rows,
                json.dumps(r.columns),
                r.nul_values,
                r.status,
                r.started_at,
                r.finished_at,
                "; ".join(r.notes) or None,
            ),
        )
    conn.commit()


# --------------------------------------------------------------------------
# Copy one table
# --------------------------------------------------------------------------


@dataclass
class Result:
    dataset: str
    table: str
    pg_schema: str
    bq_type: str | None = None
    bq_rows: int | None = None
    pg_rows: int | None = None
    columns: list = field(default_factory=list)
    nul_values: int = 0
    status: str = "pending"  # copied | skipped | dry-run | mismatch | error
    started_at: dt.datetime | None = None
    finished_at: dt.datetime | None = None
    notes: list = field(default_factory=list)


def bq_count(client: bigquery.Client, table: bigquery.Table) -> int:
    q = f"select count(*) from `{table.project}.{table.dataset_id}.{table.table_id}`"
    return list(client.query(q).result())[0][0]


def copy_table(
    client: bigquery.Client,
    bqs: bigquery_storage.BigQueryReadClient | None,
    dsn: str | None,
    ref: str,
    pg_schema: str,
    *,
    replace: bool,
    dry_run: bool,
    batch_rows: int,
) -> Result:
    dataset, table_id = ref.split(".", 1)
    r = Result(dataset=dataset, table=table_id, pg_schema=pg_schema, started_at=dt.datetime.now(dt.timezone.utc))
    conn = None
    try:
        t = client.get_table(f"{client.project}.{ref}")
        r.bq_type = t.table_type
        is_plain = t.table_type in ("TABLE", "SNAPSHOT", "CLONE")
        if not is_plain:
            r.notes.append(f"BigQuery {t.table_type} materialized as a table (read with SELECT *)")

        counters = Counters()
        cols = []
        for f in t.schema:
            ptype, note = pg_type(f)
            bq_t = f.field_type + (" REPEATED" if f.mode == "REPEATED" else "")
            cols.append({"name": f.name, "bq_type": bq_t, "pg_type": ptype})
            if note and not note.endswith("-> jsonb"):
                r.notes.append(f"{f.name}: {note}")
            if len(f.name.encode()) > PG_IDENT_MAX:
                raise RuntimeError(f"column name longer than {PG_IDENT_MAX} bytes: {f.name}")
        r.columns = cols
        if len(table_id.encode()) > PG_IDENT_MAX:
            raise RuntimeError(f"table name longer than {PG_IDENT_MAX} bytes: {table_id}")
        if not cols:
            raise RuntimeError("table has no columns")

        # Row count. tables.get is exact unless rows sit in the streaming buffer.
        if is_plain and not t.streaming_buffer:
            r.bq_rows = t.num_rows
        else:
            r.bq_rows = bq_count(client, t)

        conn = pg_connect(dsn)
        existing = pg_count(conn, pg_schema, table_id)

        if dry_run:
            r.pg_rows = existing
            r.status = "dry-run"
            state = "missing" if existing is None else f"{existing} rows in Postgres"
            would = "skip" if (existing == r.bq_rows and not replace) else "copy"
            r.notes.append(f"would {would} ({state})")
            return r

        if existing is not None and existing == r.bq_rows and not replace:
            r.pg_rows = existing
            r.status = "skipped"
            r.notes.append("row count already matches")
            return r

        ensure_schema(conn, pg_schema)
        target = sql.Identifier(pg_schema, table_id)
        col_defs = sql.SQL(", ").join(
            sql.SQL("{} {}").format(sql.Identifier(c["name"]), sql.SQL(c["pg_type"])) for c in cols
        )
        col_list = sql.SQL(", ").join(sql.Identifier(c["name"]) for c in cols)
        converters = [make_column_converter(f, counters) for f in t.schema]

        written = 0
        with conn.cursor() as cur:
            # One transaction per table: a failed or interrupted load leaves the
            # previous state (usually: no table) behind, never a partial table.
            cur.execute(sql.SQL("drop table if exists {} cascade").format(target))
            cur.execute(sql.SQL("create table {} ({})").format(target, col_defs))
            if r.bq_rows:
                if is_plain:
                    rows_iter = client.list_rows(t, page_size=batch_rows)
                else:
                    job = client.query(f"select * from `{t.project}.{t.dataset_id}.{t.table_id}`")
                    rows_iter = job.result(page_size=batch_rows)
                with cur.copy(sql.SQL("copy {} ({}) from stdin").format(target, col_list)) as copy:
                    for batch in rows_iter.to_arrow_iterable(bqstorage_client=bqs):
                        if batch.num_rows == 0:
                            continue
                        columns = []
                        for i, conv in enumerate(converters):
                            values = batch.column(i).to_pylist()
                            columns.append(conv(values) if conv else values)
                        for row in zip(*columns):
                            copy.write_row(row)
                        written += batch.num_rows
            cur.execute(sql.SQL("select count(*) from {}").format(target))
            r.pg_rows = cur.fetchone()[0]
            if r.pg_rows != r.bq_rows:
                # The source may have moved while we read; settle on a fresh count.
                fresh = bq_count(client, t)
                if fresh != r.bq_rows:
                    r.notes.append(f"BigQuery row count moved during the copy ({r.bq_rows} -> {fresh})")
                    r.bq_rows = fresh
            cur.execute(sql.SQL("analyze {}").format(target))
        conn.commit()

        r.nul_values = counters.nul_values
        if counters.nul_values:
            detail = ", ".join(f"{k}={v}" for k, v in sorted(counters.nul_columns.items()))
            r.notes.append(f"NUL bytes stripped from {counters.nul_values} values ({detail})")
        r.status = "copied" if r.pg_rows == r.bq_rows else "mismatch"
        if r.status == "mismatch":
            r.notes.append(f"ROW COUNT MISMATCH bq={r.bq_rows} pg={r.pg_rows} (stream wrote {written})")
        return r
    except Exception as e:  # noqa: BLE001 - one table must not stop the run
        if conn is not None:
            try:
                conn.rollback()
            except Exception:  # noqa: BLE001
                pass
        r.status = "error"
        r.notes.append(f"{type(e).__name__}: {str(e)[:500]}")
        return r
    finally:
        r.finished_at = dt.datetime.now(dt.timezone.utc)
        if conn is not None:
            try:
                if not dry_run:
                    conn.rollback()
                    write_manifest(conn, r)
            except Exception as e:  # noqa: BLE001
                r.notes.append(f"manifest write failed: {e}")
            conn.close()


def storage_api_usable(client: bigquery.Client, bqs, refs: list[str]) -> bool:
    """Probe once: can these credentials open a Storage API read session?"""
    from google.api_core import exceptions as gexc

    for ref in refs:
        t = client.get_table(f"{client.project}.{ref}")
        if t.table_type != "TABLE":
            continue
        try:
            bqs.create_read_session(
                parent=f"projects/{client.project}",
                read_session=bigquery_storage.types.ReadSession(
                    table=f"projects/{t.project}/datasets/{t.dataset_id}/tables/{t.table_id}",
                    data_format=bigquery_storage.types.DataFormat.ARROW,
                ),
                max_stream_count=1,
            )
            return True
        except gexc.PermissionDenied:
            return False
    return True


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Copy BigQuery tables into Postgres (BigQuery is read-only).")
    p.add_argument("--project", required=True, help="BigQuery project id")
    p.add_argument("--keyfile", help="service-account JSON keyfile (default: application default credentials)")
    p.add_argument("--location", help="BigQuery location for query jobs (default: inferred)")
    sel = p.add_argument_group("what to copy (combine freely)")
    sel.add_argument("--datasets", help="comma-separated datasets: every table in each")
    sel.add_argument(
        "--all-sources",
        action="store_true",
        help="every dataset in the project whose name does not match --exclude-datasets",
    )
    sel.add_argument("--tables", help="comma-separated dataset.table list (views here are always materialized)")
    sel.add_argument(
        "--exclude-datasets",
        default=DEFAULT_EXCLUDE,
        help=f"regex of dataset names --all-sources skips (default: {DEFAULT_EXCLUDE})",
    )
    sel.add_argument(
        "--views",
        choices=("skip", "materialize"),
        default="skip",
        help="views found via --datasets/--all-sources: skip them (default) or materialize as tables",
    )
    p.add_argument("--pg-dsn", help="Postgres DSN/URI (default: PG* environment variables)")
    p.add_argument("--schema-prefix", default="", help="prefix for the Postgres schema (dataset tiller -> <prefix>tiller)")
    p.add_argument(
        "--strip-dataset-prefix", default="",
        help="remove this prefix from the dataset name to get the Postgres schema (restoring a pg_to_bq.py backup)",
    )
    p.add_argument("--replace", action="store_true", help="drop and recreate even when the row count already matches")
    p.add_argument("--dry-run", action="store_true", help="list what would be copied; write nothing")
    p.add_argument("--jobs", type=int, default=4, help="tables copied in parallel (default 4)")
    p.add_argument(
        "--read-api",
        choices=("auto", "storage", "rest"),
        default="auto",
        help="auto: Storage Read API, falling back to REST paging when the credentials "
        "lack bigquery.readsessions.create (default)",
    )
    p.add_argument("--batch-rows", type=int, default=20000, help="page size hint for BigQuery reads")
    a = p.parse_args(argv)
    if not (a.datasets or a.all_sources or a.tables):
        p.error("give --datasets, --all-sources and/or --tables")
    return a


def main(argv=None) -> int:
    a = parse_args(argv)
    creds = None
    if a.keyfile:
        creds = service_account.Credentials.from_service_account_file(
            os.path.expanduser(a.keyfile),
            scopes=["https://www.googleapis.com/auth/bigquery.readonly", "https://www.googleapis.com/auth/cloud-platform"],
        )
    client = bigquery.Client(project=a.project, credentials=creds, location=a.location)
    bqs = None
    if a.read_api != "rest":
        bqs = bigquery_storage.BigQueryReadClient(credentials=creds)

    # ---- resolve the table list ------------------------------------------
    datasets: list[str] = []
    if a.all_sources:
        rx = re.compile(a.exclude_datasets)
        for d in client.list_datasets():
            if rx.search(d.dataset_id):
                print(f"skip dataset {d.dataset_id} (matches --exclude-datasets)")
            else:
                datasets.append(d.dataset_id)
    if a.datasets:
        datasets += [d.strip() for d in a.datasets.split(",") if d.strip()]
    refs: list[str] = []
    skipped_views: list[str] = []
    for ds in sorted(set(datasets)):
        for t in client.list_tables(f"{a.project}.{ds}", max_results=None):
            if t.table_type not in ("TABLE", "SNAPSHOT", "CLONE") and a.views == "skip":
                skipped_views.append(f"{ds}.{t.table_id} ({t.table_type})")
                continue
            refs.append(f"{ds}.{t.table_id}")
    if a.tables:
        refs += [t.strip() for t in a.tables.split(",") if t.strip()]
    refs = sorted(set(refs))
    for v in skipped_views:
        print(f"skip view {v} (use --views materialize or name it in --tables)")
    if not refs:
        print("nothing to copy")
        return 0

    # Case-only collisions would silently merge once someone drops the quotes.
    seen: dict[str, str] = {}
    for ref in refs:
        low = ref.lower()
        if low in seen:
            print(f"WARNING: {ref} and {seen[low]} differ only by case")
        seen[low] = ref

    if not a.dry_run:
        conn = pg_connect(a.pg_dsn)
        ensure_manifest(conn)
        conn.close()

    if bqs is not None and a.read_api == "auto" and not storage_api_usable(client, bqs, refs):
        print(
            "NOTE: these credentials lack bigquery.readsessions.create, so the Storage Read API is "
            "unavailable; falling back to the REST tabledata.list API (slower, same data)."
        )
        bqs = None

    # ---- copy --------------------------------------------------------------
    t0 = time.monotonic()
    results: list[Result] = []
    print(f"{len(refs)} tables, {a.jobs} in parallel{' (dry run)' if a.dry_run else ''}")

    def work(ref: str) -> Result:
        ds = ref.split(".", 1)[0]
        return copy_table(
            client, bqs, a.pg_dsn, ref, a.schema_prefix + (ds[len(a.strip_dataset_prefix):] if a.strip_dataset_prefix and ds.startswith(a.strip_dataset_prefix) else ds),
            replace=a.replace, dry_run=a.dry_run, batch_rows=a.batch_rows,
        )

    with ThreadPoolExecutor(max_workers=max(1, a.jobs)) as pool:
        futures = {pool.submit(work, ref): ref for ref in refs}
        for n, fut in enumerate(as_completed(futures), 1):
            r = fut.result()
            results.append(r)
            if r.status != "skipped" or len(refs) < 50:
                secs = (r.finished_at - r.started_at).total_seconds()
                extra = f"  [{'; '.join(r.notes)}]" if r.notes and r.status != "copied" else ""
                print(
                    f"[{n}/{len(refs)}] {r.status:8} {r.dataset}.{r.table}  bq={r.bq_rows} pg={r.pg_rows} {secs:.1f}s{extra}",
                    flush=True,
                )
    elapsed = time.monotonic() - t0

    # ---- summary -----------------------------------------------------------
    results.sort(key=lambda r: (r.dataset, r.table))
    by_status: dict[str, int] = {}
    for r in results:
        by_status[r.status] = by_status.get(r.status, 0) + 1
    print("\n== summary ==")
    per_ds: dict[str, list[Result]] = {}
    for r in results:
        per_ds.setdefault(r.dataset, []).append(r)
    for ds, rs in per_ds.items():
        ok = sum(1 for r in rs if r.status in ("copied", "skipped"))
        rows = sum(r.pg_rows or 0 for r in rs)
        print(f"{ds:32} tables={len(rs):4}  ok={ok:4}  rows={rows}")
    print("status: " + ", ".join(f"{k}={v}" for k, v in sorted(by_status.items())))

    jsonb_cols = [f"{r.dataset}.{r.table}.{c['name']} ({c['bq_type']})" for r in results for c in r.columns if c["pg_type"] == "jsonb"]
    if jsonb_cols:
        print(f"\njsonb columns ({len(jsonb_cols)}):")
        for c in jsonb_cols:
            print("  " + c)
    quoted_tables = [f"{r.dataset}.{r.table}" for r in results if needs_quoting(r.table)]
    quoted_cols = [f"{r.dataset}.{r.table}.{c['name']}" for r in results for c in r.columns if needs_quoting(c["name"])]
    if quoted_tables or quoted_cols:
        print(f"\nidentifiers that need double quotes in Postgres: {len(quoted_tables)} tables, {len(quoted_cols)} columns")
        for x in quoted_tables[:15]:
            print("  table  " + x)
        if len(quoted_tables) > 15:
            print(f"  ... {len(quoted_tables) - 15} more tables")
        for x in quoted_cols[:15]:
            print("  column " + x)
        if len(quoted_cols) > 15:
            print(f"  ... {len(quoted_cols) - 15} more columns (see {MANIFEST_SCHEMA}.{MANIFEST_TABLE}.columns)")
    nul = [(r, r.nul_values) for r in results if r.nul_values]
    if nul:
        print("\nNUL bytes stripped:")
        for r, n in nul:
            print(f"  {r.dataset}.{r.table}: {n} values")
    noted = [r for r in results if r.status == "copied" and any("-> text" in n or "materialized" in n or "moved" in n for n in r.notes)]
    if noted:
        print("\nnotes:")
        for r in noted:
            print(f"  {r.dataset}.{r.table}: {'; '.join(r.notes)}")
    bad = [r for r in results if r.status in ("error", "mismatch")]
    if bad:
        print("\nFAILED:")
        for r in bad:
            print(f"  {r.status} {r.dataset}.{r.table}: {'; '.join(r.notes)}")
    print(f"\nelapsed {elapsed:.0f}s")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
