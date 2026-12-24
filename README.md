# BridgeX

## Open Banking Connector

Plaid-style Open Banking API Connector built with Node.js, TypeScript, and Express.
OAuth 2.0 institution linking, normalized accounts/balances/transactions, AES-256-GCM
token storage, HMAC-signed webhooks, sandbox mode, and a React admin portal.

---

## Architecture

| Component   | Port | Responsibility                                           |
| ----------- | ---- | -------------------------------------------------------- |
| Express API | 4000 | Linking, unified data endpoints, webhooks, admin         |
| React admin | 3000 | Institutions, token health, webhook logs, apps           |
| PostgreSQL  | 5432 | Apps, link sessions, encrypted tokens, deliveries, audit |
| Redis       | 6379 | Rate limiting                                            |
| Background  | -    | Webhook delivery, data sync, token refresh and expiry    |

---

## Quick Start

```bash
git clone https://github.com/quantsingularity/BridgeX.git
cd BridgeX
make up
```

`make up` creates `.env` with freshly generated `ENCRYPTION_KEY` and
`ADMIN_API_KEY` values. The dashboard asks for the admin key on first use.

| Service         | URL                          |
| --------------- | ---------------------------- |
| API             | http://localhost:4000        |
| Admin dashboard | http://localhost:3000        |
| Health check    | http://localhost:4000/health |

---

## API Reference

### Authentication

Data, webhook and app endpoints use HTTP Basic Auth:

- Username: `client_id`
- Password: `client_secret`

Or headers: `X-Client-Id` + `X-Client-Secret`.

### Institution Linking (OAuth 2.0)

```bash
# 1. Create a link session
curl -X POST http://localhost:4000/v1/link/create \
  -H "Content-Type: application/json" \
  -d '{
    "client_id":      "sandbox_client_id",
    "client_secret":  "sandbox_client_secret",
    "institution_id": "chase"
  }'

# Returns: { link_url, state, expires_at, sandbox: true }
# Sandbox apps: the link is complete when this call returns

# 2. Check link status
curl -X POST http://localhost:4000/v1/link/status \
  -H "Content-Type: application/json" \
  -d '{"state": "<state from step 1>"}'

# Returns: { status: "completed", institution_id: "chase" }
```

### Unified Data Endpoints

```bash
# Get accounts (all institutions or filter by one)
curl -u sandbox_client_id:sandbox_client_secret \
  http://localhost:4000/v1/accounts?institution_id=chase

# Get balances
curl -u sandbox_client_id:sandbox_client_secret \
  http://localhost:4000/v1/balances

# Get transactions with date filter
curl -u sandbox_client_id:sandbox_client_secret \
  "http://localhost:4000/v1/transactions?start_date=2024-01-01&count=50"
```

### Webhooks

```bash
# Register a webhook
curl -u sandbox_client_id:sandbox_client_secret \
  -X POST http://localhost:4000/v1/webhooks \
  -H "Content-Type: application/json" \
  -d '{"url": "https://yourapp.com/hooks/bridgex"}'

# Returns: { webhook_secret: "..." }  <- store this for signature verification
# The URL must be https and resolve to a public address
```

Verify incoming webhook signature:

```python
# Python
import hmac, hashlib

def verify(secret, raw_body, signature_header):
    expected = "sha256=" + hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature_header)
```

```javascript
// Node.js
const { WebhooksClient } = require("bridgex-js");
const ok = WebhooksClient.verifySignature(
  secret,
  rawBody,
  req.headers["x-bridgex-signature"],
);
```

### Create an App (Admin)

```bash
curl -X POST http://localhost:4000/v1/admin/apps \
  -H "X-Admin-Key: $ADMIN_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "My Fintech App", "sandbox_mode": true}'
# Returns: { client_id, client_secret }  <- store client_secret immediately
```

---

## Supported Institutions (5 Mock Adapters)

| ID                | Name            | Country |
| ----------------- | --------------- | ------- |
| `chase`           | Chase Bank      | US      |
| `wells_fargo`     | Wells Fargo     | US      |
| `bank_of_america` | Bank of America | US      |
| `barclays`        | Barclays        | GB      |
| `revolut`         | Revolut         | GB      |

---

## SDKs

### Python SDK

```bash
pip install -e sdk/python
```

```python
from bridgex_sdk import BridgeXClient

client = BridgeXClient(
    client_id     = "sandbox_client_id",
    client_secret = "sandbox_client_secret",
    base_url      = "http://localhost:4000",
)

# Link an institution (sandbox auto-completes)
link = client.link.create("chase")

# Get accounts
accounts = client.accounts.list(institution_id="chase")

# Get transactions
result = client.transactions.list(start_date="2024-01-01")
for txn in result["transactions"]:
    print(f"{txn['date']} {txn['merchantName']} {txn['amount']} {txn['currency']}")

# Register webhook
hook = client.webhooks.register("https://myapp.com/hooks")
```

### JavaScript SDK

```bash
cd sdk/javascript && npm install
```

```javascript
const { BridgeXClient } = require("./src");

const client = new BridgeXClient({
  clientId: "sandbox_client_id",
  clientSecret: "sandbox_client_secret",
  baseUrl: "http://localhost:4000",
});

async function main() {
  const link = await client.link.create("chase");
  const accounts = await client.accounts.list({ institutionId: "chase" });
  const balances = await client.balances.list();
  const txns = await client.transactions.list({ startDate: "2024-01-01" });
  console.log(txns.transactions.length, "transactions");
}
main();
```

---

## Security

| Area            | Behaviour                                                               |
| --------------- | ----------------------------------------------------------------------- |
| Admin API       | Requires `X-Admin-Key`; disabled when `ADMIN_API_KEY` is empty          |
| Tokens, secrets | Institution tokens and webhook secrets use AES-256-GCM                  |
| Client secrets  | Only a SHA-256 digest is stored                                         |
| Webhook targets | https only; private and reserved addresses are blocked at send time too |
| Live linking    | Requires a registered `LiveInstitutionAdapter` that verifies the code   |
| Seed app        | `seed.sql` holds public sandbox credentials for local development only  |

Upgrading an existing database: run the files in `infra/postgres/migrations/`
once, in order.

---

## Linking and Events

| Feature       | Behaviour                                                             |
| ------------- | --------------------------------------------------------------------- |
| Redirect URIs | Register them on the app; `link/create` accepts only an exact match   |
| Return trip   | The browser is redirected with `state` and `status` query parameters  |
| Token refresh | Tokens are renewed five minutes before expiry when the bank allows it |
| Data sync     | Each link is checked every `SYNC_INTERVAL_MS` (default 5 minutes)     |

| Webhook event      | Sent when                                 |
| ------------------ | ----------------------------------------- |
| `account.update`   | An institution is linked                  |
| `transactions.new` | A sync finds transactions it has not seen |
| `balance.update`   | A sync finds a changed balance            |
| `token.expired`    | A token lapses and cannot be refreshed    |

---

## Administration

`ADMIN_API_KEY` is the root key. Use it to issue a named key to each
administrator, so actions are attributed in the audit log.

| Endpoint                                 | Purpose                             |
| ---------------------------------------- | ----------------------------------- |
| `POST /v1/admin/users`                   | Create a named key (root only)      |
| `DELETE /v1/admin/users/{id}`            | Revoke a named key (root only)      |
| `PATCH /v1/admin/apps/{id}`              | Disable an app or set redirect URIs |
| `POST /v1/admin/apps/{id}/rotate-secret` | Replace a client secret             |

---

## Rate Limiting

Fixed-window limits backed by Redis. Rejected requests receive `HTTP 429`. If
Redis is unreachable, each instance enforces the limits from its own memory.

| Limit                     | Default per 60 s | Variable                       |
| ------------------------- | ---------------- | ------------------------------ |
| Per client (data routes)  | 100              | `RATE_LIMIT_MAX_REQUESTS`      |
| Per IP (all `/v1` routes) | 300              | `RATE_LIMIT_MAX_PER_IP`        |
| Per IP (`/link` routes)   | 60               | `RATE_LIMIT_MAX_LINK_PER_IP`   |
| Failed credentials per IP | 20               | `RATE_LIMIT_MAX_AUTH_FAILURES` |

Behind a reverse proxy, set `TRUST_PROXY` to the number of proxies.

---

## Sandbox Mode

Apps created with `sandbox_mode: true` link without a real bank and receive mock
data. Data is available only while the institution is linked; tokens refresh
automatically. Account and transaction IDs, dates and amounts are stable across days.

---

## CI/CD

| Job                  | Checks                                                 |
| -------------------- | ------------------------------------------------------ |
| Static checks        | Black, autoflake, Prettier, actionlint, shellcheck     |
| Server and dashboard | Lint, build, tests and server coverage floors          |
| Database             | Migrated 0.1.0 schema matches a fresh install          |
| SDKs                 | Tests on several Node.js and Python versions           |
| Security             | npm and pip audits, dependency review, CodeQL          |
| Docker               | Starts the stack, runs the smoke test and scans images |

Require the `CI success` check in branch protection. Published dashboard images
use the `VITE_API_URL` repository variable, which defaults to
`http://localhost:4000`.

---

## Project Structure

| Path        | Contents                                  |
| ----------- | ----------------------------------------- |
| `server/`   | Express and TypeScript API, with tests    |
| `frontend/` | React admin dashboard                     |
| `sdk/`      | Python and JavaScript client libraries    |
| `infra/`    | Database schema, seed data and migrations |
| `scripts/`  | Environment setup                         |
| `docs/`     | API specification                         |

---

## Testing

| Command                    | Directory        | Runs                                  |
| -------------------------- | ---------------- | ------------------------------------- |
| `npm test`                 | `server`         | Unit tests, including spec accuracy   |
| `npm run test:integration` | `server`         | API tests (needs disposable services) |
| `npm test`                 | `frontend`       | Dashboard tests                       |
| `npm test`                 | `sdk/javascript` | JavaScript SDK tests                  |
| `python -m unittest`       | `sdk/python`     | Python SDK tests                      |

Requires Node.js 22.22 or later. Integration tests flush Redis and write to the
database, so never point them at real data.

---

## Documentation

| Document                          | Contents           |
| --------------------------------- | ------------------ |
| [OpenAPI spec](docs/openapi.yaml) | Every API endpoint |

---

## License

MIT. See [LICENSE](LICENSE).
