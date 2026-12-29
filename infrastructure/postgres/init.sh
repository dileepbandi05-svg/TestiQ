#!/bin/bash
# Runs once, when the database volume is first created.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres \
  -v owner_pw="$QORVEX_OWNER_PASSWORD" -v app_pw="$QORVEX_APP_PASSWORD" -v kc_pw="$KEYCLOAK_DB_PASSWORD" <<'SQL'
CREATE ROLE qorvex_owner LOGIN PASSWORD :'owner_pw' NOSUPERUSER NOBYPASSRLS;
CREATE ROLE qorvex_app   LOGIN PASSWORD :'app_pw'   NOSUPERUSER NOBYPASSRLS;
CREATE ROLE keycloak     LOGIN PASSWORD :'kc_pw'    NOSUPERUSER NOBYPASSRLS;
CREATE DATABASE qorvex   OWNER qorvex_owner;
CREATE DATABASE keycloak OWNER keycloak;
REVOKE ALL ON DATABASE qorvex, keycloak FROM PUBLIC;
GRANT CONNECT ON DATABASE qorvex TO qorvex_app;
\connect qorvex
CREATE EXTENSION vector;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO qorvex_owner;
SQL
