import cors from "cors";
import express from "express";
import helmet from "helmet";
import morgan from "morgan";
import { config } from "./config";
import { checkDbConnection } from "./db";
import { errorHandler, handle } from "./errors";
import { authFailureLimit, ipRateLimit } from "./middleware/rateLimit";
import routes from "./routes/index";
import { logger } from "./utils/logger";

export const app = express();

app.set("trust proxy", config.trustProxy);
app.use(helmet());
app.use(cors({ origin: config.cors.origins, credentials: true }));
// Query strings are left out of access logs: they can carry OAuth codes.
morgan.token("path", (req) => (req.url ?? "").split("?")[0]);
app.use(
  morgan(":remote-addr :method :path :status :response-time ms", {
    stream: { write: (message) => logger.info(message.trim()) },
  }),
);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false }));

app.get(
  "/health",
  handle(async (_req, res) => {
    const dbOk = await checkDbConnection();
    res.status(dbOk ? 200 : 503).json({
      status: dbOk ? "ok" : "degraded",
      service: "bridgex",
      version: "0.1.0",
      sandbox: config.sandboxMode,
      timestamp: new Date().toISOString(),
    });
  }),
);

app.use("/v1", ipRateLimit, authFailureLimit, routes);

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});
app.use(errorHandler);
