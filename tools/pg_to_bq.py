#!/usr/bin/env python3
"""Copy Postgres tables into BigQuery: the off-box backup of a deployment.

The reverse of bq_to_pg.py. For each Postgres schema it writes one BigQuery
dataset named <prefix><schema>, replacing each table with the current rows
(a load job with WRITE_TRUNCATE, so BigQuery time travel keeps the previous
versions for seven days). It only ever writes datasets that carry the prefix.

Restore is bq_to_pg.py with --strip-dataset-prefix.
"""

from __future__ import annotations

import argparse
import datetime as dt
import gzip
import os
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import psycopg
from psycopg import sql
from google.api_core import exceptions as gexc
from google.cloud import bigquery
from google.oauth2 import service_account

# Postgres type -> (BigQuery type, how to render the column in the export).
# "plain" lets row_to_json render it; the others cast first so nothing is
# rounded or re-encoded on the way.
TYPES = {
    "text": ("STRING", "plain"),
    "character varying": ("STRING", "plain"),
    "character": ("STRING", "plain"),
    "uuid": ("STRING", "text"),
    "smallint": ("INT64", "plain"),
    "integer": ("INT64", "plain"),
    "bigint": ("INT64", "plain"),
    "real": ("FLOAT64", "float"),
    "double precision": ("FLOAT64", "float"),
    "numeric": ("BIGNUMERIC", "text"),
    "boolean": ("BOOL", "plain"),
    "timestamp with time zone": ("TIMESTAMP", "plain"),
    "timestamp without time zone": ("DATETIME", "plain"),
    "date": ("DATE", "plain"),
    "time without time zone": ("TIME", "plain"),
    "bytea": ("BYTES", "base64"),
    # Nested as-is: a string in a JSON column loads as a JSON string, not parsed.
    "jsonb": ("JSON", "plain"),
    "json": ("JSON", "plain"),
}
MANIFEST_TABLE = "backup_log"
lock = threading.Lock()


def log(msg: str) -> None:
    with lock:
        print(f"[pg_to_bq] {msg}", flush=True)


def list_tables(conn, schemas: list[str]) -> list[tuple[str, str]]:
    rows = conn.execute(
        "select schemaname, tablename from pg_tables where schemaname = any(%s) order by 1, 2",
        (schemas,),
    ).fetchall()
    return [(r[0], r[1]) for r in rows]


def columns(conn, schema: str, table: str) -> list[tuple[str, str]]:
    return conn.execute(
        "select column_name, data_type from information_schema.columns "
        "where table_schema = %s and table_name = %s order by ordinal_position",
        (schema, table),
    ).fetchall()


def export_query(schema: str, table: str, cols: list[tuple[str, str]]):
    """SELECT producing one JSON text per row, plus the BigQuery schema."""
    entries, fields = [], []
    for name, pgtype in cols:
        bqtype, how = TYPES.get(pgtype, ("STRING", "text"))
        c = sql.SQL("t.{c}").format(c=sql.Identifier(name))
        if how == "plain":
            expr = sql.SQL("to_json({c})").format(c=c)
        elif how == "float":
            # NaN and infinities are not JSON numbers; BigQuery reads them as strings.
            expr = sql.SQL(
                "case when {c} in ('NaN', 'Infinity', '-Infinity') then to_json({c}::text) else to_json({c}) end"
            ).format(c=c)
        elif how == "base64":
            expr = sql.SQL("to_json(translate(encode({c}, 'base64'), E'\\n', ''))").format(c=c)
        else:
            expr = sql.SQL("to_json({c}::text)").format(c=c)
        entries.append(sql.SQL("({k}, {e}, {c} is null)").format(k=sql.Literal(name), e=expr, c=c))
        fields.append(bigquery.SchemaField(name, bqtype, mode="NULLABLE"))
    # A SQL NULL must be an absent key: an explicit null loads into a JSON column
    # as the JSON value null, which restores as 'null'::jsonb instead of NULL.
    # The reverse also holds, so a jsonb column holding the JSON value null keeps
    # its key (with null): only keys whose column is SQL NULL are dropped.
    q = sql.SQL(
        "select coalesce((select json_object_agg(e.k, e.v) from (values {entries}) as e(k, v, is_null) "
        "where not e.is_null), '{{}}')::text from {tbl} t"
    ).format(entries=sql.SQL(", ").join(entries), tbl=sql.Identifier(schema, table))
    return q, fields


def copy_table(dsn, client, project, prefix, schema, table, tmpdir, location):
    t0 = time.time()
    dataset = f"{prefix}{schema}"
    with psycopg.connect(dsn) as conn:
        conn.execute("set transaction isolation level repeatable read, read only")
        cols = columns(conn, schema, table)
        q, fields = export_query(schema, table, cols)
        path = os.path.join(tmpdir, f"{schema}.{table}.ndjson.gz")
        n = 0
        with gzip.open(path, "wt", compresslevel=1, encoding="utf-8") as out:
            with conn.cursor(name="export") as cur:
                cur.itersize = 20000
                cur.execute(q)
                for (line,) in cur:
                    out.write(line)
                    out.write("\n")
                    n += 1
    ref = f"{project}.{dataset}.{table}"
    try:
        cfg = bigquery.LoadJobConfig(
            schema=fields,
            source_format=bigquery.SourceFormat.NEWLINE_DELIMITED_JSON,
            write_disposition=bigquery.WriteDisposition.WRITE_TRUNCATE,
            create_disposition=bigquery.CreateDisposition.CREATE_IF_NEEDED,
        )
        with open(path, "rb") as fh:
            job = client.load_table_from_file(fh, ref, job_config=cfg, location=location)
        job.result()
        got = client.get_table(ref).num_rows
    finally:
        os.unlink(path)
    return {"schema": schema, "table": table, "pg_rows": n, "bq_rows": got, "seconds": round(time.time() - t0, 1)}


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Back up Postgres schemas into BigQuery datasets.")
    p.add_argument("--project", required=True)
    p.add_argument("--keyfile")
    p.add_argument("--location", default="US")
    p.add_argument("--pg-dsn", help="Postgres DSN/URI (default: PG* environment variables)")
    p.add_argument("--schemas", required=True, help="comma-separated Postgres schemas")
    p.add_argument("--dataset-prefix", required=True, help="BigQuery dataset = <prefix><schema>; must be non-empty")
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--dry-run", action="store_true")
    a = p.parse_args(argv)
    if not a.dataset_prefix.strip():
        p.error("--dataset-prefix must be non-empty: this tool never writes an unprefixed dataset")
    schemas = [s.strip() for s in a.schemas.split(",") if s.strip()]
    dsn = a.pg_dsn or ""
    creds = service_account.Credentials.from_service_account_file(a.keyfile) if a.keyfile else None
    client = bigquery.Client(project=a.project, credentials=creds)

    with psycopg.connect(dsn) as conn:
        tables = list_tables(conn, schemas)
    missing = sorted(set(schemas) - {s for s, _ in tables})
    if missing:
        log(f"no tables in schemas: {', '.join(missing)}")
    log(f"{len(tables)} tables in {len(schemas)} schemas -> {a.project}.{a.dataset_prefix}<schema>")
    if a.dry_run:
        for s, t in tables:
            print(f"{s}.{t}")
        return 0

    for s in sorted({s for s, _ in tables} | {"meta"}):
        ds = bigquery.Dataset(f"{a.project}.{a.dataset_prefix}{s}")
        ds.location = a.location
        ds.description = "Backup copy of a self-hosted Nexus Postgres schema. Written by pg_to_bq.py; do not edit."
        client.create_dataset(ds, exists_ok=True)

    run_at = dt.datetime.now(dt.timezone.utc).isoformat()
    results, failures = [], []
    with tempfile.TemporaryDirectory(prefix="pg_to_bq_") as tmpdir:
        with ThreadPoolExecutor(max_workers=a.jobs) as pool:
            futs = {
                pool.submit(copy_table, dsn, client, a.project, a.dataset_prefix, s, t, tmpdir, a.location): (s, t)
                for s, t in tables
            }
            for i, fut in enumerate(as_completed(futs), 1):
                s, t = futs[fut]
                try:
                    r = fut.result()
                    r["ok"] = r["pg_rows"] == r["bq_rows"]
                    r["error"] = None
                except (gexc.GoogleAPIError, psycopg.Error, OSError) as e:
                    r = {"schema": s, "table": t, "pg_rows": None, "bq_rows": None, "seconds": None, "ok": False,
                         "error": str(e)[:1000]}
                results.append(r)
                if not r["ok"]:
                    failures.append(r)
                    log(f"FAIL {s}.{t}: {r['error'] or 'row count ' + str(r['pg_rows']) + ' != ' + str(r['bq_rows'])}")
                elif i % 50 == 0 or r["seconds"] > 30:
                    log(f"{i}/{len(tables)} {s}.{t} {r['pg_rows']} rows {r['seconds']}s")

    manifest = f"{a.project}.{a.dataset_prefix}meta.{MANIFEST_TABLE}"
    cfg = bigquery.LoadJobConfig(
        schema=[
            bigquery.SchemaField("run_at", "TIMESTAMP"),
            bigquery.SchemaField("schema", "STRING"),
            bigquery.SchemaField("table", "STRING"),
            bigquery.SchemaField("pg_rows", "INT64"),
            bigquery.SchemaField("bq_rows", "INT64"),
            bigquery.SchemaField("seconds", "FLOAT64"),
            bigquery.SchemaField("ok", "BOOL"),
            bigquery.SchemaField("error", "STRING"),
        ],
        write_disposition=bigquery.WriteDisposition.WRITE_APPEND,
    )
    client.load_table_from_json([{"run_at": run_at, **r} for r in results], manifest, job_config=cfg,
                                location=a.location).result()

    rows = sum(r["pg_rows"] or 0 for r in results)
    log(f"done: {len(results) - len(failures)} of {len(results)} tables ok, {rows} rows, log in {manifest}")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
