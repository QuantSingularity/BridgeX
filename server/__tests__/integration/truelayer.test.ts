/**
 * The TrueLayer adapter against a stand-in for TrueLayer's HTTP API, driven
 * through BridgeX's own link and data routes. Needs Postgres and Redis.
 */
import http from "http";
import { AddressInfo } from "net";
import request from "supertest";
import { registerTrueLayer } from "../../src/adapters/truelayer";
import { app } from "../../src/app";
import { pool } from "../../src/db";
import { connectRedis, redis } from "../../src/redis";

const ADMIN = { "X-Admin-Key": process.env.ADMIN_API_KEY! };
const today = new Date().toISOString().slice(0, 10);

const tokenRequests: URLSearchParams[] = [];
const dataRequests: URL[] = [];
let cardsStatus = 200;
let accountsStatus = 200;

const DATA: Record<string, unknown[]> = {
  "/data/v1/accounts": [
    {
      account_id: "acc1",
      account_type: "TRANSACTION",
      display_name: "Current",
      currency: "GBP",
      account_number: { number: "12345678" },
    },
    { account_id: "acc2", account_type: "SAVINGS", currency: "GBP" },
  ],
  "/data/v1/cards": [
    { account_id: "card1", currency: "GBP", partial_card_number: "4321" },
  ],
  "/data/v1/accounts/acc1/balance": [
    { currency: "GBP", current: 100, available: 90 },
  ],
  "/data/v1/accounts/acc2/balance": [{ currency: "GBP", current: 500 }],
  "/data/v1/cards/card1/balance": [
    { currency: "GBP", current: 250, available: 750, credit_limit: 1000 },
  ],
  "/data/v1/accounts/acc1/transactions": [
    {
      transaction_id: "t-changes",
      normalised_provider_transaction_id: "t-stable",
      timestamp: `${today}T10:00:00Z`,
      description: "COFFEE",
      amount: -3.5,
      currency: "GBP",
      transaction_classification: ["Food", "Coffee"],
    },
  ],
  "/data/v1/accounts/acc2/transactions": [],
  "/data/v1/cards/card1/transactions": [
    {
      transaction_id: "c1",
      timestamp: `${today}T09:00:00Z`,
      amount: 20,
      currency: "GBP",
      transaction_category: "PURCHASE",
    },
  ],
};

const bank = http.createServer((req, res) => {
  const url = new URL(req.url!, "http://bank");
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname === "/connect/token") {
      const form = new URLSearchParams(body);
      tokenRequests.push(form);
      if (form.get("code") === "bad") return reply(400, { error: "invalid" });
      return reply(200, {
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_in: 3600,
      });
    }
    dataRequests.push(url);
    if (req.headers.authorization !== "Bearer access-1") return reply(401, {});
    if (url.pathname === "/data/v1/cards" && cardsStatus !== 200) {
      return reply(cardsStatus, {});
    }
    if (url.pathname === "/data/v1/accounts" && accountsStatus !== 200) {
      return reply(accountsStatus, {});
    }
    return reply(200, { results: DATA[url.pathname] ?? [] });
  });
});

let auth: [string, string];
let base: string;

const get = (path: string) =>
  request(app)
    .get(path)
    .auth(...auth);

async function startLink(): Promise<string> {
  const res = await request(app)
    .post("/v1/link/create")
    .send({
      client_id: auth[0],
      client_secret: auth[1],
      institution_id: "barclays",
    })
    .expect(201);
  return res.body.state;
}

beforeAll(async () => {
  await connectRedis();
  await redis.flushDb();
  await new Promise<void>((done) => bank.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(bank.address() as AddressInfo).port}`;
  registerTrueLayer({
    clientId: "tl-id",
    clientSecret: "tl-secret",
    environment: "sandbox",
    providers: { barclays: "uk-cs-mock" },
    hosts: { auth: base, api: base },
  });
  const created = await request(app)
    .post("/v1/admin/apps")
    .set(ADMIN)
    .send({ name: "live app", sandbox_mode: false })
    .expect(201);
  auth = [created.body.client_id, created.body.client_secret];
});

afterAll(async () => {
  await new Promise((done) => bank.close(done));
  await redis.quit();
  await pool.end();
});

test("sends the user to TrueLayer with the state and provider", async () => {
  const state = await startLink();
  const res = await request(app)
    .get(`/v1/link/authorize?state=${state}`)
    .expect(302);
  const url = new URL(res.headers.location);
  expect(url.origin).toBe(base);
  expect(url.searchParams.get("state")).toBe(state);
  expect(url.searchParams.get("providers")).toBe("uk-cs-mock");
  expect(url.searchParams.get("scope")).toContain("offline_access");
  expect(url.searchParams.get("redirect_uri")).toMatch(/\/v1\/link\/callback$/);
});

test("a rejected code fails the link", async () => {
  const state = await startLink();
  await request(app).get(`/v1/link/callback?state=${state}&code=bad`);
  const res = await request(app).post("/v1/link/status").send({ state });
  expect(res.body.status).toBe("failed");
});

test("exchanges the code and normalizes accounts and money", async () => {
  const state = await startLink();
  await request(app)
    .get(`/v1/link/callback?state=${state}&code=good&scope=accounts`)
    .expect(200);
  expect(tokenRequests.at(-1)!.get("grant_type")).toBe("authorization_code");
  expect(tokenRequests.at(-1)!.get("client_secret")).toBe("tl-secret");

  const { accounts } = (await get("/v1/accounts").expect(200)).body;
  expect(
    accounts.map((a: { id: string; type: string; mask: string }) => [
      a.id,
      a.type,
      a.mask,
    ]),
  ).toEqual([
    ["acc1", "checking", "5678"],
    ["acc2", "savings", ""],
    ["card1", "credit", "4321"],
  ]);

  const { balances } = (await get("/v1/balances").expect(200)).body;
  expect(balances[2]).toMatchObject({
    accountId: "card1",
    current: -250,
    available: 750,
    limit: 1000,
  });

  const { transactions } = (await get("/v1/transactions").expect(200)).body;
  const byId = Object.fromEntries(
    transactions.map((t: { id: string }) => [t.id, t]),
  );
  // Money out is positive for both an account and a card.
  expect(byId["t-stable"]).toMatchObject({ amount: 3.5, type: "debit" });
  expect(byId.c1).toMatchObject({ amount: 20, type: "debit" });
});

test("never asks for transactions from the future", async () => {
  dataRequests.length = 0;
  await get("/v1/transactions?end_date=2999-01-01").expect(200);
  const ranged = dataRequests.filter((u) => u.searchParams.has("to"));
  expect(ranged.length).toBeGreaterThan(0);
  expect(ranged.every((u) => u.searchParams.get("to") === today)).toBe(true);
  await get("/v1/transactions?start_date=2999-01-01").expect(200);
});

test("works for a bank without cards, and reports a failing bank", async () => {
  cardsStatus = 501;
  const { accounts } = (await get("/v1/accounts").expect(200)).body;
  expect(accounts).toHaveLength(2);

  accountsStatus = 500;
  await get("/v1/accounts").expect(502);
  cardsStatus = accountsStatus = 200;
});
