#!/usr/bin/env sh
# Creates .env from .env.example with freshly generated secrets.
set -eu
cd "$(dirname "$0")/.."

[ -f .env ] && exit 0

random_hex() {
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

umask 077
sed -e "s/^ENCRYPTION_KEY=.*/ENCRYPTION_KEY=$(random_hex)/" \
  -e "s/^ADMIN_API_KEY=.*/ADMIN_API_KEY=$(random_hex)/" \
  .env.example >.env
echo "Created .env with new secrets. ADMIN_API_KEY unlocks the dashboard."
