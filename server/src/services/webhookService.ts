import axios from "axios";
import { config } from "../config";
import { Query, query } from "../db";
import { WebhookEvent } from "../models/types";
import { decrypt, hmacSign } from "../utils/crypto";
import { logger } from "../utils/logger";
import {
  assertSafeWebhookUrl,
  webhookHttpAgent,
  webhookHttpsAgent,
} from "../utils/network";

/** Deliveries sent at the same time. */
const BATCH_SIZE = 20;
/** One run keeps claiming batches for this long while there is a backlog. */
const RUN_BUDGET_MS = 30_000;
const { timeoutMs, maxRetries, retryBackoff } = config.webhook;

interface Delivery {
  id: string;
  event_type: string;
  payload: Record<string, unknown>;
  attempts: number;
  webhook_url: string;
  webhook_secret: string | null;
}

export async function queueWebhookEvent(
  appId: string,
  event: WebhookEvent,
  run: Query = query,
): Promise<void> {
  // Without a webhook there is nobody to tell, and a backlog would all be sent,
  // long out of date, when one is registered.
  await run(
    `INSERT INTO webhook_deliveries (app_id, event_type, payload, status)
     SELECT id, $2, $3::jsonb, 'pending' FROM apps
     WHERE id = $1 AND webhook_url IS NOT NULL`,
    [appId, event.eventType, JSON.stringify(event)],
  );
}

/**
 * Atomically leases due deliveries so concurrent workers never send the same
 * one. A lease left behind by a crashed worker expires and is picked up again.
 */
function claimDueDeliveries(): Promise<Delivery[]> {
  return query<Delivery>(
    `WITH due AS (
       SELECT wd.id FROM webhook_deliveries wd
       JOIN apps a ON a.id = wd.app_id
       WHERE wd.status IN ('pending', 'retrying', 'delivering')
         AND (wd.next_retry_at IS NULL OR wd.next_retry_at <= NOW())
         AND a.webhook_url IS NOT NULL
       ORDER BY wd.created_at
       LIMIT $1
       FOR UPDATE OF wd SKIP LOCKED
     )
     UPDATE webhook_deliveries wd
     SET status = 'delivering',
         next_retry_at = NOW() + $2 * INTERVAL '1 millisecond'
     FROM due, apps a
     WHERE wd.id = due.id AND a.id = wd.app_id
     RETURNING wd.id, wd.event_type, wd.payload, wd.attempts,
               a.webhook_url, a.webhook_secret`,
    [BATCH_SIZE, timeoutMs * 3],
  );
}

async function send(delivery: Delivery): Promise<number> {
  await assertSafeWebhookUrl(delivery.webhook_url);

  // Sign and send the same bytes so receivers can verify the raw body.
  const body = JSON.stringify(delivery.payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-BridgeX-Event": delivery.event_type,
    "X-BridgeX-Delivery-Id": delivery.id,
  };
  if (delivery.webhook_secret) {
    const secret = decrypt(delivery.webhook_secret);
    headers["X-BridgeX-Signature"] = `sha256=${hmacSign(secret, body)}`;
  }

  const response = await axios.post(delivery.webhook_url, body, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    maxRedirects: 0,
    maxContentLength: 64 * 1024,
    proxy: false,
    responseType: "text",
    httpAgent: webhookHttpAgent,
    httpsAgent: webhookHttpsAgent,
  });
  return response.status;
}

async function deliver(delivery: Delivery): Promise<void> {
  const attempts = delivery.attempts + 1;
  try {
    const status = await send(delivery);
    await query(
      `UPDATE webhook_deliveries
       SET status = 'delivered', attempts = $1, response_code = $2,
           next_retry_at = NULL, delivered_at = NOW()
       WHERE id = $3`,
      [attempts, status, delivery.id],
    );
    logger.info("Webhook delivered", { id: delivery.id, status });
  } catch (error) {
    const failed = attempts >= maxRetries;
    const message = (error as Error).message;
    await query(
      `UPDATE webhook_deliveries
       SET status = $1, attempts = $2, response_code = $3, response_body = $4,
           next_retry_at = $5
       WHERE id = $6`,
      [
        failed ? "failed" : "retrying",
        attempts,
        axios.isAxiosError(error) ? (error.response?.status ?? null) : null,
        message.slice(0, 500),
        failed ? null : new Date(Date.now() + retryBackoff * attempts),
        delivery.id,
      ],
    );
    logger.warn("Webhook delivery failed", {
      id: delivery.id,
      attempt: attempts,
      error: message,
    });
  }
}

export async function deliverPendingWebhooks(): Promise<void> {
  const deadline = Date.now() + RUN_BUDGET_MS;
  let claimed: number;
  do {
    const deliveries = await claimDueDeliveries();
    claimed = deliveries.length;
    await Promise.all(deliveries.map(deliver));
  } while (claimed === BATCH_SIZE && Date.now() < deadline);
}

/** Gives up on everything still waiting to be sent for an app. */
export async function cancelDeliveries(
  appId: string,
  reason: string,
  onlyIfUnregistered = false,
): Promise<void> {
  await query(
    `UPDATE webhook_deliveries
     SET status = 'failed', response_body = $2, next_retry_at = NULL
     WHERE app_id = $1 AND status IN ('pending', 'retrying', 'delivering')
       AND (NOT $3 OR EXISTS
         (SELECT 1 FROM apps WHERE id = $1 AND webhook_url IS NULL))`,
    [appId, reason, onlyIfUnregistered],
  );
}

export async function getDeliveryLogs(
  appId: string,
  limit = 50,
): Promise<unknown[]> {
  return query(
    `SELECT id, event_type, status, attempts, response_code, delivered_at, created_at
     FROM webhook_deliveries WHERE app_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [appId, limit],
  );
}
