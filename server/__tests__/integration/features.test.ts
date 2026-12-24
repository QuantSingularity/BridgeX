import request from "supertest";
import { registerLiveAdapter } from "../../src/adapters/liveAdapter";
import { app } from "../../src/app";
import { pool, query } from "../../src/db";
import { connectRedis, redis } from "../../src/redis";
import { refreshExpiringTokens } from "../../src/services/refreshService";
import { syncLinkedInstitutions } from "../../src/services/syncService";
import {
  getDecryptedToken,
  sweepExpiredTokens,
} from "../../src/services/tokenService";

const ROOT = { "X-Admin-Key": process.env.ADMIN_API_KEY! };
const DONE = "https://app.test/linked";

interface TestApp {
  id: string;
  client_id: string;
  client_secret: string;
}

async function createApp(
  sandbox_mode = true,
  redirect_uris: string[] = [],
): Promise<TestApp> {
  const res = await request(app)
    .post("/v1/admin/apps")
    .set(ROOT)
    .send({ name: "feature test", sandbox_mode, redirect_uris })
    .expect(201);
  return res.body;
}

const link = (target: TestApp, institution_id: string, redirect_uri?: string) =>
  request(app).post("/v1/link/create").send({
    client_id: target.client_id,
    client_secret: target.client_secret,
    institution_id,
    redirect_uri,
  });

const authorizePath = (linkUrl: string) => {
  const url = new URL(linkUrl);
  return `${url.pathname}${url.search}`;
};

let failRefresh = false;

beforeAll(async () => {
  await connectRedis();
  registerLiveAdapter("barclays", {
    buildAuthorizationUrl: ({ state }) => `https://bank.test/auth?s=${state}`,
    exchangeCode: async ({ code }) => {
      if (code !== "good") throw new Error("bad code");
      return {
        accessToken: "first-access",
        refreshToken: "first-refresh",
        expiresAt: new Date(Date.now() + 60_000),
      };
    },
    refreshTokens: async (refreshToken) => {
      if (failRefresh) throw new Error("refresh rejected");
      return {
        accessToken: `renewed-with-${refreshToken}`,
        expiresAt: new Date(Date.now() + 3_600_000),
      };
    },
    getAccounts: async () => [],
    getBalances: async () => [],
    getTransactions: async () => [],
  });
});
beforeEach(async () => {
  await redis.flushDb();
});
afterAll(async () => {
  await redis.quit();
  await pool.end();
});

describe("redirect URIs", () => {
  test("only registered URIs are accepted", async () => {
    const target = await createApp(true, [DONE]);
    await link(target, "chase", "https://evil.test/x").expect(400);

    const res = await link(target, "chase", DONE).expect(201);
    const back = await request(app)
      .get(authorizePath(res.body.link_url))
      .expect(302);
    const location = new URL(back.headers.location);
    expect(location.origin + location.pathname).toBe(DONE);
    expect(location.searchParams.get("status")).toBe("completed");
    expect(location.searchParams.get("state")).toBe(res.body.state);
  });

  test("plain http is refused for remote hosts", async () => {
    await request(app)
      .post("/v1/admin/apps")
      .set(ROOT)
      .send({ name: "bad", redirect_uris: ["http://app.test/x"] })
      .expect(400);
  });

  test.each([
    ["good", "completed"],
    ["garbage", "failed"],
  ])("a live callback with a %s code returns %s", async (code, status) => {
    const target = await createApp(false, [DONE]);
    const res = await link(target, "barclays", DONE).expect(201);
    const back = await request(app)
      .get(`/v1/link/callback?code=${code}&state=${res.body.state}`)
      .expect(302);
    expect(new URL(back.headers.location).searchParams.get("status")).toBe(
      status,
    );
  });
});

describe("token refresh", () => {
  async function linkLive() {
    const target = await createApp(false);
    const res = await link(target, "barclays").expect(201);
    await request(app)
      .get(`/v1/link/callback?code=good&state=${res.body.state}`)
      .expect(200);
    return target;
  }

  test("renews a token that is about to expire", async () => {
    failRefresh = false;
    const target = await linkLive();
    expect(await refreshExpiringTokens()).toBeGreaterThan(0);
    const token = await getDecryptedToken(target.id, "barclays");
    expect(token?.accessToken).toBe("renewed-with-first-refresh");
  });

  test("expires a lapsed token that cannot be renewed", async () => {
    failRefresh = true;
    const target = await linkLive();
    await query(
      `UPDATE institution_tokens SET token_expires_at = NOW() - INTERVAL '1 minute'
       WHERE app_id = $1`,
      [target.id],
    );
    await refreshExpiringTokens();
    await sweepExpiredTokens();
    const [row] = await query<{ status: string }>(
      "SELECT status FROM institution_tokens WHERE app_id = $1",
      [target.id],
    );
    expect(row.status).toBe("expired");
  });
});

describe("data sync events", () => {
  test("records a baseline, then reports only changes", async () => {
    const target = await createApp();
    await query("UPDATE apps SET webhook_url = $1 WHERE id = $2", [
      "https://example.com/hook",
      target.id,
    ]);
    await link(target, "chase").expect(201);

    const events = async () =>
      (
        await query<{ event_type: string }>(
          `SELECT event_type FROM webhook_deliveries
           WHERE app_id = $1 AND event_type IN ('transactions.new', 'balance.update')
           ORDER BY event_type`,
          [target.id],
        )
      ).map((row) => row.event_type);
    const syncAgain = async () => {
      await query(
        "UPDATE institution_tokens SET next_sync_at = NULL WHERE app_id = $1",
        [target.id],
      );
      await syncLinkedInstitutions();
    };

    await syncAgain();
    await syncAgain();
    expect(await events()).toEqual([]);
    const [token] = await query<{ last_used_at: Date | null }>(
      "SELECT last_used_at FROM institution_tokens WHERE app_id = $1",
      [target.id],
    );
    expect(token.last_used_at).toBeNull();

    // Pretend the last pass saw one transaction fewer and other balances.
    await query(
      `UPDATE institution_tokens
       SET sync_transaction_ids = sync_transaction_ids[2:],
           sync_balance_hash = 'stale'
       WHERE app_id = $1`,
      [target.id],
    );
    await syncAgain();
    expect(await events()).toEqual(["balance.update", "transactions.new"]);
  });
});

describe("administrators", () => {
  test("named keys work, are audited and can be revoked", async () => {
    const name = `ops-${Date.now()}`;
    const created = await request(app)
      .post("/v1/admin/users")
      .set(ROOT)
      .send({ name })
      .expect(201);
    const key = { "X-Admin-Key": created.body.key as string };

    await request(app).get("/v1/admin/stats").set(key).expect(200);
    await request(app).get("/v1/admin/users").set(key).expect(403);

    const made = await request(app)
      .post("/v1/admin/apps")
      .set(key)
      .send({ name: "by ops" })
      .expect(201);
    const audit = await request(app)
      .get(`/v1/admin/audit?app_id=${made.body.id}`)
      .set(ROOT)
      .expect(200);
    expect(audit.body.audit[0].actor).toBe(name);

    await request(app)
      .delete(`/v1/admin/users/${created.body.id}`)
      .set(ROOT)
      .expect(204);
    await request(app).get("/v1/admin/stats").set(key).expect(401);
  });

  test("can rotate a client secret and disable an app", async () => {
    const target = await createApp();
    const me = (secret: string) =>
      request(app).get("/v1/apps/me").auth(target.client_id, secret);

    const rotated = await request(app)
      .post(`/v1/admin/apps/${target.id}/rotate-secret`)
      .set(ROOT)
      .expect(200);
    await me(target.client_secret).expect(401);
    await me(rotated.body.client_secret).expect(200);

    await request(app)
      .patch(`/v1/admin/apps/${target.id}`)
      .set(ROOT)
      .send({ is_active: false })
      .expect(200);
    await me(rotated.body.client_secret).expect(401);
  });
});
