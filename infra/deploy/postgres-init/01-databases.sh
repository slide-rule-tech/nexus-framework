#!/bin/bash
# Runs once, on an empty data directory. Two databases on one server:
#   convex_self_hosted  the Convex backend's own store
#   warehouse           ingestion landing tables, dbt models and app tables
# and three warehouse roles: owner (dbt, migrations), writer (the app's
# writes), reader (queries; cannot write, 30 s statement timeout).
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U postgres <<SQL
create role convex login password '${CONVEX_DB_PASSWORD}';
create database convex_self_hosted owner convex;

create role warehouse_owner login password '${WAREHOUSE_OWNER_PASSWORD}' createrole;
create role warehouse_writer login password '${WAREHOUSE_WRITER_PASSWORD}';
create role warehouse_reader login password '${WAREHOUSE_READER_PASSWORD}';
create database warehouse owner warehouse_owner;
revoke all on database warehouse from public;
grant connect on database warehouse to warehouse_writer, warehouse_reader;
alter role warehouse_reader set statement_timeout = '30s';
alter role warehouse_reader set default_transaction_read_only = on;
SQL
psql -v ON_ERROR_STOP=1 -U postgres -d warehouse <<SQL
-- Everything the owner creates from now on is readable by the reader and
-- writable by the writer, in every schema, without per-table grants.
alter default privileges for role warehouse_owner grant usage on schemas to warehouse_reader, warehouse_writer;
alter default privileges for role warehouse_owner grant select on tables to warehouse_reader;
alter default privileges for role warehouse_owner grant select, insert, update, delete on tables to warehouse_writer;
alter default privileges for role warehouse_owner grant usage, select on sequences to warehouse_writer;
grant usage on schema public to warehouse_reader, warehouse_writer;
SQL
