import express from "express";
import request from "supertest";
import { config } from "../src/config";
import { authFailureLimit, ipRateLimit } from "../src/middleware/rateLimit";

// Redis is never connected here, which exercises the outage path.
describe("rate limiting without Redis", () => {
  test("still caps requests per IP", async () => {
    const app = express().use(ipRateLimit, (_req, res) => {
      res.sendStatus(200);
    });
    const agent = request(app);
    for (let i = 0; i < config.rateLimit.maxRequestsPerIp; i++) {
      await agent.get("/").expect(200);
    }
    await agent.get("/").expect(429);
  }, 30_000);

  test("still blocks repeated credential failures", async () => {
    const app = express().use(authFailureLimit, (_req, res) => {
      res.sendStatus(401);
    });
    const agent = request(app);
    for (let i = 0; i < config.rateLimit.maxAuthFailures; i++) {
      await agent.get("/").expect(401);
    }
    await agent.get("/").expect(429);
  });
});
