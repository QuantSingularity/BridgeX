import dotenv from "dotenv";
dotenv.config();

const PLACEHOLDER_KEY = "change-me-exactly-32-chars-long!!";

function intEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return value;
}

function encryptionKey(): string {
  const key = process.env.ENCRYPTION_KEY ?? "";
  if (key.length < 32 || key === PLACEHOLDER_KEY) {
    throw new Error(
      "ENCRYPTION_KEY must be set to a private value of at least 32 characters",
    );
  }
  return key;
}

/** Live UK bank connections. Null until both credentials are set. */
function trueLayer() {
  const clientId = process.env.TRUELAYER_CLIENT_ID ?? "";
  const clientSecret = process.env.TRUELAYER_CLIENT_SECRET ?? "";
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new Error(
      "Set both TRUELAYER_CLIENT_ID and TRUELAYER_CLIENT_SECRET, or neither",
    );
  }
  const environment = process.env.TRUELAYER_ENV || "sandbox";
  if (environment !== "sandbox" && environment !== "live") {
    throw new Error("TRUELAYER_ENV must be sandbox or live");
  }
  // TrueLayer's sandbox offers only its mock bank.
  const provider = (name: string, live: string) =>
    process.env[name] || (environment === "live" ? live : "uk-cs-mock");
  return {
    clientId,
    clientSecret,
    environment: environment as "sandbox" | "live",
    providers: {
      barclays: provider("TRUELAYER_PROVIDERS_BARCLAYS", "ob-barclays"),
      revolut: provider("TRUELAYER_PROVIDERS_REVOLUT", "ob-revolut"),
    },
  };
}

/** Empty means the admin API is disabled. */
function adminApiKey(): string {
  const key = process.env.ADMIN_API_KEY ?? "";
  if (key && key.length < 32) {
    throw new Error("ADMIN_API_KEY must be at least 32 characters");
  }
  return key;
}

export const config = {
  port: intEnv("PORT", 4000, 1),
  nodeEnv: process.env.NODE_ENV || "development",
  logLevel: process.env.LOG_LEVEL || "info",
  sandboxMode: process.env.SANDBOX_MODE !== "false",
  /** Number of reverse proxies in front of the API, used to find client IPs. */
  trustProxy: intEnv("TRUST_PROXY", 0),

  db: {
    url:
      process.env.DATABASE_URL ||
      "postgresql://bridgex:bridgex_secret@localhost:5432/bridgex",
  },
  redis: { url: process.env.REDIS_URL || "redis://localhost:6379/0" },
  encryption: { key: encryptionKey() },
  admin: { apiKey: adminApiKey() },
  trueLayer: trueLayer(),
  oauth: {
    callbackBaseUrl:
      process.env.OAUTH_CALLBACK_BASE_URL || "http://localhost:4000",
  },

  rateLimit: {
    windowMs: intEnv("RATE_LIMIT_WINDOW_MS", 60_000, 1000),
    maxRequests: intEnv("RATE_LIMIT_MAX_REQUESTS", 100, 1),
    maxRequestsPerIp: intEnv("RATE_LIMIT_MAX_PER_IP", 300, 1),
    maxLinkRequestsPerIp: intEnv("RATE_LIMIT_MAX_LINK_PER_IP", 60, 1),
    maxAuthFailures: intEnv("RATE_LIMIT_MAX_AUTH_FAILURES", 20, 1),
  },

  webhook: {
    maxRetries: intEnv("WEBHOOK_MAX_RETRIES", 3, 1),
    retryBackoff: intEnv("WEBHOOK_RETRY_BACKOFF_MS", 5000),
    timeoutMs: intEnv("WEBHOOK_TIMEOUT_MS", 10_000, 100),
    /** Permits http and private addresses. Local development only. */
    allowPrivateTargets: process.env.ALLOW_PRIVATE_WEBHOOKS === "true",
  },

  sync: {
    /** How often each linked institution is checked for new data. */
    intervalMs: intEnv("SYNC_INTERVAL_MS", 300_000, 1000),
  },

  cors: {
    origins: (process.env.CORS_ORIGINS || "http://localhost:3000")
      .split(",")
      .map((origin) => origin.trim()),
  },
} as const;
