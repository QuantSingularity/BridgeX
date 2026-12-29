#!/usr/bin/env sh
# Adds the demo sandbox app to the running stack. Its credentials are public, so
# use it on your own machine only.
set -eu
cd "$(dirname "$0")/.."

docker compose exec -T postgres sh -c \
  'psql -q -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  <infra/postgres/seed.sql
echo "Added sandbox_client_id / sandbox_client_secret. Do not use it in production."
