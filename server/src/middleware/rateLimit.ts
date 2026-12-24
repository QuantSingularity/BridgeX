/**
 * Fixed-window rate limiting backed by Redis. If Redis is unreachable, each
 * instance keeps its own counters in memory until it returns.
 */
import { Request, RequestHandler } from "express";
import { config } from "../config";
import { redis } from "../redis";
import { logger } from "../utils/logger";
import type { AuthedRequest } from "./auth";

const { windowMs } = config.rateLimit;

const MAX_LOCAL_KEYS = 10_000;
const local = new Map<string, { count: number; resetAt: number }>();

function localEntry(key: string) {
  const entry = local.get(key);
  if (entry && entry.resetAt > Date.now()) return entry;
  local.delete(key);
  return undefined;
}

function localIncrement(key: string): number {
  const entry = localEntry(key);
  if (entry) return ++entry.count;
  // Maps iterate in insertion order, so this drops the oldest window.
  if (local.size >= MAX_LOCAL_KEYS) local.delete(local.keys().next().value!);
  local.set(key, { count: 1, resetAt: Date.now() + windowMs });
  return 1;
}

function degraded(error: unknown): void {
  logger.warn("Rate limiter using local counters", {
    error: (error as Error).message,
  });
}

async function increment(key: string): Promise<number> {
  try {
    const [count] = await redis
      .multi()
      .incr(key)
      .pExpire(key, windowMs, "NX")
      .exec();
    return Number(count);
  } catch (error) {
    degraded(error);
    return localIncrement(key);
  }
}

async function current(key: string): Promise<number> {
  try {
    return Number(await redis.get(key));
  } catch (error) {
    degraded(error);
    return localEntry(key)?.count ?? 0;
  }
}

const tooMany = {
  error: "rate_limit_exceeded",
  retryAfter: Math.ceil(windowMs / 1000),
};

function limiter(
  scope: string,
  max: number,
  keyOf: (req: Request) => string,
): RequestHandler {
  return async (req, res, next) => {
    const count = await increment(`bridgex:rl:${scope}:${keyOf(req)}`);
    res.setHeader("X-RateLimit-Limit", max);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, max - count));
    if (count > max) {
      res.status(429).json(tooMany);
      return;
    }
    next();
  };
}

const ipOf = (req: Request) => req.ip ?? "unknown";

export const ipRateLimit = limiter(
  "ip",
  config.rateLimit.maxRequestsPerIp,
  ipOf,
);

export const clientRateLimit = limiter(
  "client",
  config.rateLimit.maxRequests,
  (req) => (req as AuthedRequest).client_id ?? ipOf(req),
);

/** Blocks an IP that keeps presenting bad credentials. */
export const authFailureLimit: RequestHandler = async (req, res, next) => {
  const key = `bridgex:authfail:${ipOf(req)}`;
  if ((await current(key)) >= config.rateLimit.maxAuthFailures) {
    res.status(429).json(tooMany);
    return;
  }
  res.on("finish", () => {
    if (res.statusCode === 401) void increment(key);
  });
  next();
};
