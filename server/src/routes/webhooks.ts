import { Router } from "express";
import { query, queryOne } from "../db";
import { handle } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { cancelDeliveries, getDeliveryLogs } from "../services/webhookService";
import { encrypt, generateSecret } from "../utils/crypto";
import { assertSafeWebhookUrl } from "../utils/network";
import { deliveriesQuery, webhookBody } from "../validation";

export const webhooksRouter = Router();

webhooksRouter.post(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const { url } = webhookBody.parse(req.body);
    await assertSafeWebhookUrl(url);

    const secret = generateSecret(32);
    // Events left over from before there was anywhere to send them.
    await cancelDeliveries(req.app_id!, "No webhook was registered", true);
    await query(
      `UPDATE apps SET webhook_url = $1, webhook_secret = $2, updated_at = NOW()
       WHERE id = $3`,
      [url, encrypt(secret), req.app_id],
    );

    res.status(201).json({
      webhook_url: url,
      webhook_secret: secret,
      message: "Store webhook_secret securely. It will not be shown again.",
      events: [
        "transactions.new",
        "balance.update",
        "account.update",
        "token.expired",
      ],
    });
  }),
);

webhooksRouter.get(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const row = await queryOne<{ webhook_url: string | null }>(
      `SELECT webhook_url FROM apps WHERE id = $1`,
      [req.app_id],
    );
    res.json({ webhook_url: row?.webhook_url ?? null });
  }),
);

webhooksRouter.delete(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    await query(
      `UPDATE apps SET webhook_url = NULL, webhook_secret = NULL WHERE id = $1`,
      [req.app_id],
    );
    await cancelDeliveries(req.app_id!, "Webhook removed");
    res.status(204).end();
  }),
);

webhooksRouter.get(
  "/deliveries",
  handle<AuthedRequest>(async (req, res) => {
    const { limit } = deliveriesQuery.parse(req.query);
    const deliveries = await getDeliveryLogs(req.app_id!, limit);
    res.json({ deliveries, count: deliveries.length });
  }),
);
