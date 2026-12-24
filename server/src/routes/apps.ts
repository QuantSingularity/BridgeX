import { Router } from "express";
import { queryOne } from "../db";
import { handle } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { checkTokenHealth, listTokensForApp } from "../services/tokenService";

export const appsRouter = Router();

// GET /apps/me: current app and its linked institutions
appsRouter.get(
  "/me",
  handle<AuthedRequest>(async (req, res) => {
    const appId = req.app_id!;
    const [app, tokens, health] = await Promise.all([
      queryOne(
        `SELECT id, name, client_id, sandbox_mode, webhook_url, created_at
         FROM apps WHERE id = $1`,
        [appId],
      ),
      listTokensForApp(appId),
      checkTokenHealth(appId),
    ]);
    res.json({ app, linked_institutions: tokens, token_health: health });
  }),
);
