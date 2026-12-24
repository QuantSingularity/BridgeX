import { RequestHandler, Router } from "express";
import { authenticate, requireAdmin, requireRoot } from "../middleware/auth";
import { clientRateLimit } from "../middleware/rateLimit";
import { accountsRouter } from "./accounts";
import { adminRouter } from "./admin";
import { adminUsersRouter } from "./adminUsers";
import { appsRouter } from "./apps";
import { balancesRouter } from "./balances";
import { institutionsRouter } from "./institutions";
import { linkRouter } from "./link";
import { transactionsRouter } from "./transactions";
import { webhooksRouter } from "./webhooks";

const client = [authenticate, clientRateLimit];

/** Every route group under /v1. Tests compare this with the OpenAPI spec. */
export const mounts: [string, RequestHandler[], Router][] = [
  ["/institutions", [], institutionsRouter],
  ["/link", [], linkRouter],
  ["/admin/users", [requireAdmin, requireRoot], adminUsersRouter],
  ["/admin", [requireAdmin], adminRouter],
  ["/accounts", client, accountsRouter],
  ["/transactions", client, transactionsRouter],
  ["/balances", client, balancesRouter],
  ["/webhooks", client, webhooksRouter],
  ["/apps", client, appsRouter],
];

const router = Router();
for (const [path, guards, routes] of mounts) {
  router.use(path, ...guards, routes);
}

export default router;
