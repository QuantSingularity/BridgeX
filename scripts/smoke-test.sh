#!/usr/bin/env bash
# Checks a running stack end to end. Uses the sandbox app from seed.sql.
set -euo pipefail
cd "$(dirname "$0")/.."

api="${API_URL:-http://localhost:4000}"
web="${WEB_URL:-http://localhost:3000}"
admin_key="${ADMIN_API_KEY:-$(sed -n 's/^ADMIN_API_KEY=//p' .env)}"
auth="sandbox_client_id:sandbox_client_secret"
credentials='"client_id":"sandbox_client_id","client_secret":"sandbox_client_secret"'
body="$(mktemp)"
trap 'rm -f "$body"' EXIT

# expect STATUS DESCRIPTION CURL_ARGS...
expect() {
  local want="$1" name="$2" got
  shift 2
  got="$(curl -sS -m 15 -o "$body" -w '%{http_code}' "$@")" || got="no response"
  if [ "$got" != "$want" ]; then
    echo "FAIL $name: expected $want, got $got"
    cat "$body"
    exit 1
  fi
  echo "ok   $name"
}

for url in "$api/health" "$web/"; do
  curl -fsS -o /dev/null --retry 30 --retry-delay 2 --retry-all-errors "$url"
done

expect 401 "admin API needs a key" "$api/v1/admin/stats"
expect 200 "admin API accepts the key" \
  -H "X-Admin-Key: $admin_key" "$api/v1/admin/stats"
expect 201 "sandbox link" -H 'Content-Type: application/json' \
  -d "{$credentials,\"institution_id\":\"chase\"}" "$api/v1/link/create"
expect 200 "accounts" -u "$auth" "$api/v1/accounts?institution_id=chase"
grep -q '"count":3' "$body"
expect 200 "balances" -u "$auth" "$api/v1/balances"
expect 200 "transactions" -u "$auth" "$api/v1/transactions?count=5"
expect 400 "invalid input" -u "$auth" "$api/v1/transactions?count=abc"
expect 200 "revoke link" -X DELETE -H 'Content-Type: application/json' \
  -d "{$credentials}" "$api/v1/link/chase"
expect 200 "dashboard page" "$web/"
expect 200 "dashboard proxies the API" "$web/v1/institutions"
