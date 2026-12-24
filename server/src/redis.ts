import { createClient } from "redis";
import { config } from "./config";
import { logger } from "./utils/logger";

// Without an offline queue, commands fail fast during an outage instead of
// hanging the request until Redis returns.
export const redis = createClient({
  url: config.redis.url,
  disableOfflineQueue: true,
});

redis.on("error", (error) =>
  logger.error("Redis error", { error: error.message }),
);

export async function connectRedis(): Promise<void> {
  if (!redis.isOpen) await redis.connect();
}
