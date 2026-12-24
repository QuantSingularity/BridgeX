#!/usr/bin/env bash
# Upgrades the 0.1.0 schema with every migration and checks that the result
# matches a fresh install. Needs a Postgres server configured through the
# standard PG* variables, with a user allowed to create databases.
set -euo pipefail
cd "$(dirname "$0")/../infra/postgres"

fresh=bridgex_check_fresh
upgraded=bridgex_check_upgraded
trap 'dropdb --if-exists "$fresh"; dropdb --if-exists "$upgraded"' EXIT

load() {
  psql -q -v ON_ERROR_STOP=1 -d "$1" -f "$2" >/dev/null
}

columns() {
  psql -At -d "$1" -c "
    SELECT table_name, column_name, data_type, is_nullable, column_default
    FROM information_schema.columns WHERE table_schema = 'public'
    ORDER BY table_name, column_name"
}

constraints() {
  psql -At -d "$1" -c "
    SELECT conrelid::regclass, pg_get_constraintdef(oid)
    FROM pg_constraint WHERE connamespace = 'public'::regnamespace
    ORDER BY conrelid::regclass::text, 2"
}

createdb "$fresh"
createdb "$upgraded"
load "$fresh" init.sql
load "$upgraded" baseline/0.1.0.sql
for migration in migrations/*.sql; do
  load "$upgraded" "$migration"
done

diff <(columns "$fresh") <(columns "$upgraded")
diff <(constraints "$fresh") <(constraints "$upgraded")
echo "Upgraded schema matches a fresh install."
