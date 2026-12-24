"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const http = require("http");
const {
  BridgeXClient,
  BridgeXAuthError,
  BridgeXError,
  WebhooksClient,
} = require("../src");

const seen = [];
let respond;
let server;
let options;
let client;

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, body, req });
      respond(res);
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  options = {
    clientId: "id",
    clientSecret: "secret",
    // A path prefix, as used behind a gateway.
    baseUrl: `http://127.0.0.1:${server.address().port}/gateway/`,
  };
  // Generous, so a slow CI runner cannot time out an ordinary request.
  client = new BridgeXClient({ ...options, timeout: 10_000 });
});

after(() => {
  server.closeAllConnections();
  server.close();
});

const reply = (status, body) => (res) => res.writeHead(status).end(body);

test("sends credentials, the base path and encoded values", async () => {
  respond = reply(200, "{}");
  await client.accounts.get("a/b");
  const { url, req } = seen.at(-1);
  assert.strictEqual(url, "/gateway/v1/accounts/a%2Fb");
  assert.strictEqual(
    req.headers.authorization,
    `Basic ${Buffer.from("id:secret").toString("base64")}`,
  );
});

test("sends the redirect URI when creating a link", async () => {
  respond = reply(201, "{}");
  await client.link.create("chase", "https://app.test/done");
  assert.strictEqual(
    JSON.parse(seen.at(-1).body).redirect_uri,
    "https://app.test/done",
  );
});

test("maps error statuses to error types", async () => {
  respond = reply(401, '{"error":"Invalid credentials"}');
  await assert.rejects(client.accounts.list(), BridgeXAuthError);
});

test("reports a non-JSON error body as a BridgeXError", async () => {
  respond = reply(502, "<html>Bad gateway</html>");
  await assert.rejects(client.accounts.list(), {
    name: "BridgeXError",
    statusCode: 502,
  });
});

test("gives up after the timeout", async () => {
  respond = () => {};
  const impatient = new BridgeXClient({ ...options, timeout: 200 });
  await assert.rejects(impatient.accounts.list(), (error) => {
    assert.ok(error instanceof BridgeXError);
    return error.message === "Request timed out";
  });
});

test("verifies webhook signatures", () => {
  const signature =
    "sha256=" + crypto.createHmac("sha256", "k").update("body").digest("hex");
  assert.ok(WebhooksClient.verifySignature("k", "body", signature));
  assert.ok(!WebhooksClient.verifySignature("k", "other", signature));
});
