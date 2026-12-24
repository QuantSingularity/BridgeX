/**
 * API tests against real Postgres and Redis. Load infra/postgres/init.sql and
 * seed.sql into DATABASE_URL first.
 */
import request from "supertest";
import { registerLiveAdapter } from "../../src/adapters/liveAdapter";
import { app } from "../../src/app";
import { pool, query } from "../../src/db";
import { connectRedis, redis } from "../../src/redis";

const AUTH: [string, string] = ["sandbox_client_id", "sandbox_client_secret"];
const ADMIN = { "X-Admin-Key": process.env.ADMIN_API_KEY! };
const credentials = { client_id: AUTH[0], client_secret: AUTH[1] };

const link = (institution_id: string, body = credentials) =>
  request(app)
    .post("/v1/link/create")
    .send({ ...body, institution_id });

const get = (path: string) =>
  request(app)
    .get(path)
    .auth(...AUTH);

async function createApp(sandbox_mode: boolean) {
  const res = await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "test app", sandbox_mode });
  expect(res.status).toBe(201);
  return res.body as { client_id: string; client_secret: string };
}

beforeAll(connectRedis);
beforeEach(async () => {
  await redis.flushDb();
});
afterAll(async () => {
  await redis.quit();
  await pool.end();
});

describe("admin API", () => {
  test.each(["/v1/admin/stats", "/v1/admin/apps", "/v1/admin/tokens"])(
    "%s requires the admin key",
    async (path) => {
      await request(app).get(path).expect(401);
      await request(app).get(path).set("X-Admin-Key", "wrong").expect(401);
      await request(app).get(path).set(ADMIN).expect(200);
    },
  );

  test("stores only a hash of the client secret", async () => {
    const created = await createApp(true);
    const [row] = await query<{ client_secret_hash: string }>(
      "SELECT client_secret_hash FROM apps WHERE client_id = $1",
      [created.client_id],
    );
    expect(row.client_secret_hash).not.toBe(created.client_secret);
    await request(app)
      .get("/v1/apps/me")
      .auth(created.client_id, created.client_secret)
      .expect(200);
  });
});

describe("input validation", () => {
  test.each([
    "/v1/admin/audit?app_id=abc",
    "/v1/admin/audit?limit=abc",
    "/v1/admin/webhooks?limit=-1",
  ])("%s is rejected", async (path) => {
    await request(app).get(path).set(ADMIN).expect(400);
  });

  test.each([
    "/v1/webhooks/deliveries?limit=abc",
    "/v1/transactions?count=abc",
    "/v1/transactions?offset=-1",
    "/v1/transactions?start_date=2024-02-31",
    "/v1/accounts?institution_id=nope",
    "/v1/accounts?institution_id=chase&institution_id=barclays",
  ])("%s is rejected", async (path) => {
    await get(path).expect(400);
  });
});

describe("sandbox linking and data", () => {
  test("completes immediately and paginates across banks", async () => {
    await link("chase").expect(201);
    await link("barclays").expect(201);

    const first = await get("/v1/transactions?count=5").expect(200);
    const second = await get("/v1/transactions?count=5&offset=5").expect(200);
    const both = await get("/v1/transactions?count=10").expect(200);

    expect(first.body.count).toBe(5);
    expect([...first.body.transactions, ...second.body.transactions]).toEqual(
      both.body.transactions,
    );
  });

  test("revoking a link removes access to its data", async () => {
    await link("revolut").expect(201);
    await get("/v1/accounts?institution_id=revolut").expect(200);
    await request(app).delete("/v1/link/revolut").send(credentials).expect(200);
    await get("/v1/accounts?institution_id=revolut").expect(404);
  });
});

describe("live linking", () => {
  test("is refused without an adapter", async () => {
    const live = await createApp(false);
    await link("chase", live).expect(501);
  });

  test("only accepts a code the institution accepts", async () => {
    registerLiveAdapter("wells_fargo", {
      buildAuthorizationUrl: ({ state }) => `https://bank.test/auth?s=${state}`,
      exchangeCode: async ({ code }) => {
        if (code !== "good") throw new Error("bad code");
        return { accessToken: "live-token" };
      },
      getAccounts: async () => [],
      getBalances: async () => [],
      getTransactions: async () => [],
    });
    const live = await createApp(false);

    const bad = await link("wells_fargo", live).expect(201);
    await request(app)
      .get(`/v1/link/callback?code=garbage&state=${bad.body.state}`)
      .expect(502);

    const good = await link("wells_fargo", live).expect(201);
    const callback = `/v1/link/callback?code=good&state=${good.body.state}`;
    await request(app).get(callback).expect(200);
    await request(app).get(callback).expect(400);
  });
});

describe("abuse protection", () => {
  test("rejects private webhook targets", async () => {
    await request(app)
      .post("/v1/webhooks")
      .auth(...AUTH)
      .send({ url: "https://127.0.0.1:6379/" })
      .expect(400);
  });

  test("throttles repeated bad credentials", async () => {
    const bad = { client_id: AUTH[0], client_secret: "guess" };
    const statuses: number[] = [];
    for (let i = 0; i < 25; i++) {
      statuses.push((await link("chase", bad)).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});

test("audit log can be filtered by the seeded app ID", async () => {
  await request(app)
    .get("/v1/admin/audit?app_id=00000000-0000-0000-0000-000000000001")
    .set(ADMIN)
    .expect(200);
});

test("the link flow has its own tighter limit", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 61; i++) {
    const res = await request(app).post("/v1/link/status").send({});
    statuses.push(res.status);
  }
  expect(statuses.slice(0, 60).every((s) => s === 400)).toBe(true);
  expect(statuses.at(-1)).toBe(429);
});
