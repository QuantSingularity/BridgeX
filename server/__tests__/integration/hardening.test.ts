/** Webhook queueing, the sandbox switch and input handling. */
import http from "http";
import { AddressInfo } from "net";
import request from "supertest";
import { app } from "../../src/app";
import { config } from "../../src/config";
import { pool, query } from "../../src/db";
import { connectRedis, redis } from "../../src/redis";
import {
  deliverPendingWebhooks,
  queueWebhookEvent,
} from "../../src/services/webhookService";
import { WebhookEvent } from "../../src/models/types";

const ADMIN = { "X-Admin-Key": process.env.ADMIN_API_KEY! };
const settings = config as unknown as {
  sandboxMode: boolean;
  webhook: { allowPrivateTargets: boolean };
};

let appId: string;
let auth: [string, string];
let received = 0;

const sink = http.createServer((req, res) => {
  req.resume();
  req.on("end", () => {
    received += 1;
    res.end();
  });
});

const event = (): WebhookEvent => ({
  eventType: "account.update",
  institutionId: "chase",
  appId,
  timestamp: new Date().toISOString(),
  data: {},
});

const statuses = async () =>
  Object.fromEntries(
    (
      await query<{ status: string; n: number }>(
        `SELECT status, COUNT(*)::int AS n FROM webhook_deliveries
         WHERE app_id = $1 GROUP BY status`,
        [appId],
      )
    ).map((row) => [row.status, row.n]),
  );

const register = () =>
  request(app)
    .post("/v1/webhooks")
    .auth(...auth)
    .send({ url: `http://127.0.0.1:${(sink.address() as AddressInfo).port}/h` })
    .expect(201);

beforeAll(async () => {
  settings.webhook.allowPrivateTargets = true;
  await connectRedis();
  await new Promise<void>((done) => sink.listen(0, "127.0.0.1", done));
  const res = await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "hardening app" })
    .expect(201);
  appId = res.body.id;
  auth = [res.body.client_id, res.body.client_secret];
});

beforeEach(async () => {
  await redis.flushDb();
});

afterAll(async () => {
  settings.sandboxMode = true;
  // Leave nothing queued for the other test files to deliver.
  await query(`DELETE FROM apps WHERE name = 'hardening app' AND id = $1`, [
    appId,
  ]).catch(() => undefined);
  await new Promise((done) => sink.close(done));
  await redis.quit();
  await pool.end();
});

test("nothing is queued while no webhook is registered", async () => {
  await queueWebhookEvent(appId, event());
  expect(await statuses()).toEqual({});
});

test("events left from before registration are not sent", async () => {
  await query(
    `INSERT INTO webhook_deliveries (app_id, event_type, payload)
     VALUES ($1, 'account.update', '{}')`,
    [appId],
  );
  await register();
  expect(await statuses()).toEqual({ failed: 1 });
});

test("one run works through a backlog larger than a batch", async () => {
  for (let i = 0; i < 45; i++) await queueWebhookEvent(appId, event());
  received = 0;
  await deliverPendingWebhooks();
  expect(received).toBe(45);
  expect(await statuses()).toEqual({ failed: 1, delivered: 45 });
});

test("removing the webhook cancels what is waiting", async () => {
  await queueWebhookEvent(appId, event());
  await request(app)
    .delete("/v1/webhooks")
    .auth(...auth)
    .expect(204);
  expect((await statuses()).pending).toBeUndefined();
});

test("a null character is a client error", async () => {
  await request(app)
    .post("/v1/link/create")
    .send({
      client_id: "a\u0000b",
      client_secret: "x",
      institution_id: "chase",
    })
    .expect(400);
  await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "a\u0000b" })
    .expect(400);
});

test("SANDBOX_MODE=false turns sandbox apps off", async () => {
  const link = {
    client_id: auth[0],
    client_secret: auth[1],
    institution_id: "chase",
  };
  settings.sandboxMode = false;
  await request(app).post("/v1/link/create").send(link).expect(403);
  await request(app)
    .get("/v1/accounts")
    .auth(...auth)
    .expect(403);
  await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "x", sandbox_mode: true })
    .expect(403);
  const live = await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "defaults to live" })
    .expect(201);
  expect(live.body.sandbox_mode).toBe(false);
  settings.sandboxMode = true;
  await request(app).post("/v1/link/create").send(link).expect(201);
});
