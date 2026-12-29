import { registerTrueLayer } from "./adapters/truelayer";
import { app } from "./app";
import { config } from "./config";
import { pool } from "./db";
import { connectRedis, redis } from "./redis";
import { refreshExpiringTokens } from "./services/refreshService";
import { syncLinkedInstitutions } from "./services/syncService";
import { sweepExpiredTokens } from "./services/tokenService";
import { deliverPendingWebhooks } from "./services/webhookService";
import { logger } from "./utils/logger";

const running = new Set<Promise<void>>();

/**
 * Runs a job now and then on an interval, skipping a tick while the last run
 * is still going.
 */
function schedule(
  name: string,
  intervalMs: number,
  job: () => Promise<unknown>,
): NodeJS.Timeout {
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    const run: Promise<void> = job()
      .then(() => undefined)
      .catch((error: Error) => {
        logger.error(`${name} failed`, { error: error.message });
      })
      .finally(() => {
        busy = false;
        running.delete(run);
      });
    running.add(run);
  };
  tick();
  return setInterval(tick, intervalMs);
}

connectRedis().catch((error: Error) =>
  logger.error("Redis connection failed", { error: error.message }),
);

if (config.trueLayer) {
  const institutions = registerTrueLayer(config.trueLayer);
  logger.info("TrueLayer enabled", {
    environment: config.trueLayer.environment,
    institutions,
  });
}

const timers = [
  schedule("Webhook delivery", 5_000, deliverPendingWebhooks),
  schedule("Data sync", 30_000, syncLinkedInstitutions),
  // Refresh first, so only tokens that could not be renewed are expired.
  schedule("Token maintenance", 60_000, async () => {
    await refreshExpiringTokens();
    await sweepExpiredTokens();
  }),
];

const server = app.listen(config.port, () => {
  logger.info(`BridgeX server started on :${config.port}`, {
    env: config.nodeEnv,
    sandbox: config.sandboxMode,
  });
});

let stopping = false;

/** Finishes in-flight requests and jobs before closing connections. */
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  logger.info(`${signal} received, shutting down`);
  timers.forEach(clearInterval);
  setTimeout(() => process.exit(1), 15_000).unref();

  await new Promise((done) => server.close(done));
  await Promise.all(running);
  await Promise.allSettled([pool.end(), redis.quit()]);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
