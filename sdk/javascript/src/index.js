"use strict";

/**
 * BridgeX JavaScript SDK
 * ======================
 * npm install ./sdk/javascript    (from the repository; not published on npm)
 *
 * Requires Node.js 18 or later.
 *
 * Usage:
 *   const { BridgeXClient } = require('bridgex-js');
 *
 *   const client = new BridgeXClient({
 *     clientId:     'bx_abc123',
 *     clientSecret: 'your_secret',
 *     baseUrl:      'http://localhost:4000',
 *   });
 *
 *   const link     = await client.link.create('chase');
 *   const accounts = await client.accounts.list({ institutionId: 'chase' });
 *   const txns     = await client.transactions.list({ startDate: '2024-01-01' });
 *   const balances = await client.balances.list();
 */

const crypto = require("crypto");

class BridgeXError extends Error {
  constructor(message, statusCode = 0) {
    super(message);
    this.name = "BridgeXError";
    this.statusCode = statusCode;
  }
}

class BridgeXAuthError extends BridgeXError {}
class BridgeXNotFoundError extends BridgeXError {}
class BridgeXRateLimitError extends BridgeXError {}

// -- HTTP helper ---------------------------------------------------------------

const ERRORS = {
  401: BridgeXAuthError,
  404: BridgeXNotFoundError,
  429: BridgeXRateLimitError,
};

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function createTransport({ baseUrl, headers, timeout }) {
  // A loop rather than a regex, which backtracks badly on long runs of "/".
  let end = baseUrl.length;
  while (end > 0 && baseUrl[end - 1] === "/") end--;
  const base = baseUrl.slice(0, end);

  return async function request(method, path, body) {
    let response;
    let text;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: body
          ? { ...headers, "Content-Type": "application/json" }
          : headers,
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(timeout),
      });
      text = await response.text();
    } catch (error) {
      throw new BridgeXError(
        error.name === "TimeoutError" ? "Request timed out" : error.message,
      );
    }

    const data = text ? parseJson(text) : {};
    if (!response.ok) {
      const ErrorType = ERRORS[response.status] || BridgeXError;
      throw new ErrorType(data?.error || text, response.status);
    }
    if (data === null) {
      throw new BridgeXError("Invalid response", response.status);
    }
    return data;
  };
}

/** Builds a query string, leaving out unset values. */
function query(params) {
  const search = new URLSearchParams(
    Object.entries(params).filter(([, value]) => value != null),
  ).toString();
  return search ? `?${search}` : "";
}

const id = encodeURIComponent;

// -- Sub-clients ---------------------------------------------------------------

class InstitutionsClient {
  constructor(request) {
    this._request = request;
  }

  async list() {
    return (await this._request("GET", "/v1/institutions")).institutions;
  }

  async get(institutionId) {
    return this._request("GET", `/v1/institutions/${id(institutionId)}`);
  }
}

class LinkClient {
  constructor(request, clientId, clientSecret) {
    this._request = request;
    this._credentials = { client_id: clientId, client_secret: clientSecret };
  }

  async create(institutionId, redirectUri = null) {
    return this._request("POST", "/v1/link/create", {
      ...this._credentials,
      institution_id: institutionId,
      redirect_uri: redirectUri,
    });
  }

  async status(state) {
    return this._request("POST", "/v1/link/status", { state });
  }

  async revoke(institutionId) {
    return this._request(
      "DELETE",
      `/v1/link/${id(institutionId)}`,
      this._credentials,
    );
  }
}

class AccountsClient {
  constructor(request) {
    this._request = request;
  }

  async list({ institutionId } = {}) {
    const qs = query({ institution_id: institutionId });
    return (await this._request("GET", `/v1/accounts${qs}`)).accounts;
  }

  async get(accountId, institutionId) {
    const qs = query({ institution_id: institutionId });
    return this._request("GET", `/v1/accounts/${id(accountId)}${qs}`);
  }
}

class BalancesClient {
  constructor(request) {
    this._request = request;
  }

  async list({ institutionId } = {}) {
    const qs = query({ institution_id: institutionId });
    return (await this._request("GET", `/v1/balances${qs}`)).balances;
  }
}

class TransactionsClient {
  constructor(request) {
    this._request = request;
  }

  async list({
    institutionId,
    accountId,
    startDate,
    endDate,
    count = 100,
    offset = 0,
  } = {}) {
    const qs = query({
      count,
      offset,
      institution_id: institutionId,
      account_id: accountId,
      start_date: startDate,
      end_date: endDate,
    });
    return this._request("GET", `/v1/transactions${qs}`);
  }
}

class WebhooksClient {
  constructor(request) {
    this._request = request;
  }

  async register(url) {
    return this._request("POST", "/v1/webhooks", { url });
  }

  async get() {
    return this._request("GET", "/v1/webhooks");
  }

  async delete() {
    return this._request("DELETE", "/v1/webhooks");
  }

  async deliveries(limit = 50) {
    const qs = query({ limit });
    return (await this._request("GET", `/v1/webhooks/deliveries${qs}`))
      .deliveries;
  }

  static verifySignature(secret, rawBody, signatureHeader) {
    const expected =
      "sha256=" +
      crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    try {
      return crypto.timingSafeEqual(
        Buffer.from(expected),
        Buffer.from(signatureHeader),
      );
    } catch {
      return false;
    }
  }
}

// -- Main client ---------------------------------------------------------------

class BridgeXClient {
  /**
   * @param {object} options
   * @param {string} options.clientId
   * @param {string} options.clientSecret
   * @param {string} [options.baseUrl='http://localhost:4000']
   * @param {number} [options.timeout=30000]
   */
  constructor({
    clientId,
    clientSecret,
    baseUrl = "http://localhost:4000",
    timeout = 30000,
  }) {
    const auth = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
    const request = createTransport({
      baseUrl,
      timeout,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
        "User-Agent": "bridgex-js/0.1.0",
      },
    });

    this.institutions = new InstitutionsClient(request);
    this.link = new LinkClient(request, clientId, clientSecret);
    this.accounts = new AccountsClient(request);
    this.balances = new BalancesClient(request);
    this.transactions = new TransactionsClient(request);
    this.webhooks = new WebhooksClient(request);
    this._request = request;
  }

  async health() {
    return this._request("GET", "/health");
  }
}

module.exports = {
  BridgeXClient,
  BridgeXError,
  BridgeXAuthError,
  BridgeXNotFoundError,
  BridgeXRateLimitError,
  WebhooksClient,
};
