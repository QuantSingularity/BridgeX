/** Delivery worker: signing, retries and exclusive claiming. */
process.env.ALLOW_PRIVATE_WEBHOOKS = "true";

import http from "http";
import type { AddressInfo } from "net";
import { pool, query } from "../../src/db";
import {
  deliverPendingWebhooks,
  queueWebhookEvent,
} from "../../src/services/webhookService";
import { encrypt, hmacSign } from "../../src/utils/crypto";

const APP_ID = "00000000-0000-0000-0000-000000000001";
const received: { body: string; signature: string }[] = [];

const receiver = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    received.push({
      body,
      signature: String(req.headers["x-bridgex-signature"]),
    });
    res.end("ok");
  });
});

beforeAll(async () => {
  await new Promise<void>((done) => receiver.listen(0, "127.0.0.1", done));
  const { port } = receiver.address() as AddressInfo;
  await query("DELETE FROM webhook_deliveries");
  await query(
    "UPDATE apps SET webhook_url = $1, webhook_secret = $2 WHERE id = $3",
    [`http://localhost:${port}/hook`, encrypt("signing-secret"), APP_ID],
  );
});

afterAll(async () => {
  await query(
    "UPDATE apps SET webhook_url = NULL, webhook_secret = NULL WHERE id = $1",
    [APP_ID],
  );
  receiver.close();
  await pool.end();
});

test("concurrent workers deliver each signed event once", async () => {
  await queueWebhookEvent(APP_ID, {
    eventType: "account.update",
    institutionId: "chase",
    appId: APP_ID,
    timestamp: new Date().toISOString(),
    data: {},
  });

  await Promise.all([deliverPendingWebhooks(), deliverPendingWebhooks()]);

  expect(received).toHaveLength(1);
  const [{ body, signature }] = received;
  expect(signature).toBe(`sha256=${hmacSign("signing-secret", body)}`);

  const rows = await query<{ status: string }>(
    "SELECT status FROM webhook_deliveries",
  );
  expect(rows).toEqual([{ status: "delivered" }]);
});
