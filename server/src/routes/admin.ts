import { randomBytes } from "crypto";
import { Router } from "express";
import { config } from "../config";
import { query } from "../db";
import { handle, HttpError } from "../errors";
import { assertSandboxAllowed, AuthedRequest } from "../middleware/auth";
import { listAudit, recordAudit } from "../services/auditService";
import { generateSecret, hashSecret } from "../utils/crypto";
import {
  adminListQuery,
  createAppBody,
  idParam,
  updateAppBody,
} from "../validation";

export const adminRouter = Router();

// GET /admin/stats - dashboard summary
adminRouter.get(
  "/stats",
  handle(async (_req, res) => {
    const [counts] = await query<{
      total_apps: string;
      active_tokens: string;
      pending_webhooks: string;
      total_deliveries: string;
    }>(`
    SELECT
      (SELECT COUNT(*) FROM apps WHERE is_active=true)             AS total_apps,
      (SELECT COUNT(*) FROM institution_tokens WHERE status='active') AS active_tokens,
      (SELECT COUNT(*) FROM webhook_deliveries WHERE status IN ('pending','retrying','delivering')) AS pending_webhooks,
      (SELECT COUNT(*) FROM webhook_deliveries)                    AS total_deliveries
  `);

    const institutions = await query(`
    SELECT institution_id, COUNT(*) AS linked_count
    FROM institution_tokens WHERE status='active'
    GROUP BY institution_id ORDER BY linked_count DESC
  `);

    const recentDeliveries = await query(`
    SELECT event_type, status, attempts, delivered_at, created_at
    FROM webhook_deliveries ORDER BY created_at DESC LIMIT 20
  `);

    res.json({
      stats: counts,
      institutions_summary: institutions,
      recent_deliveries: recentDeliveries,
      generated_at: new Date().toISOString(),
    });
  }),
);

// GET /admin/apps - list all apps
adminRouter.get(
  "/apps",
  handle(async (_req, res) => {
    const apps = await query(`
    SELECT a.id, a.name, a.client_id, a.sandbox_mode, a.is_active,
           a.webhook_url, a.redirect_uris, a.created_at,
           COUNT(DISTINCT it.id) AS linked_institutions,
           COUNT(DISTINCT wd.id) AS total_webhook_deliveries
    FROM apps a
    LEFT JOIN institution_tokens it ON it.app_id = a.id AND it.status = 'active'
    LEFT JOIN webhook_deliveries  wd ON wd.app_id = a.id
    GROUP BY a.id
    ORDER BY a.created_at DESC
  `);
    res.json({ apps, count: apps.length });
  }),
);

// POST /admin/apps - create a new app
adminRouter.post(
  "/apps",
  handle<AuthedRequest>(async (req, res) => {
    const body = createAppBody.parse(req.body);
    const sandboxMode = body.sandbox_mode ?? config.sandboxMode;
    assertSandboxAllowed(sandboxMode);
    const clientId = `bx_${randomBytes(8).toString("hex")}`;
    const clientSecret = generateSecret(24);

    const [app] = await query<{ id: string }>(
      `INSERT INTO apps
         (name, client_id, client_secret_hash, sandbox_mode, redirect_uris)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, client_id, sandbox_mode, redirect_uris, created_at`,
      [
        body.name,
        clientId,
        hashSecret(clientSecret),
        sandboxMode,
        body.redirect_uris,
      ],
    );

    await recordAudit({
      appId: app.id,
      actor: req.actor,
      action: "app.created",
      resource: app.id,
      ipAddress: req.ip,
      details: { name: body.name, sandbox_mode: sandboxMode },
    });

    res.status(201).json({
      ...app,
      client_secret: clientSecret,
      note: "Store client_secret securely. It will not be shown again.",
    });
  }),
);

// PATCH /admin/apps/:id - enable, disable or change redirect URIs
adminRouter.patch(
  "/apps/:id",
  handle<AuthedRequest>(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = updateAppBody.parse(req.body);

    const [app] = await query(
      `UPDATE apps
       SET is_active = COALESCE($1, is_active),
           redirect_uris = COALESCE($2, redirect_uris),
           updated_at = NOW()
       WHERE id = $3
       RETURNING id, name, client_id, is_active, redirect_uris`,
      [body.is_active ?? null, body.redirect_uris ?? null, id],
    );
    if (!app) throw new HttpError(404, "App not found");

    await recordAudit({
      appId: id,
      actor: req.actor,
      action: "app.updated",
      resource: id,
      ipAddress: req.ip,
      details: body,
    });
    res.json(app);
  }),
);

// POST /admin/apps/:id/rotate-secret - the old secret stops working at once
adminRouter.post(
  "/apps/:id/rotate-secret",
  handle<AuthedRequest>(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const clientSecret = generateSecret(24);

    const [app] = await query<{ client_id: string }>(
      `UPDATE apps SET client_secret_hash = $1, updated_at = NOW()
       WHERE id = $2 RETURNING client_id`,
      [hashSecret(clientSecret), id],
    );
    if (!app) throw new HttpError(404, "App not found");

    await recordAudit({
      appId: id,
      actor: req.actor,
      action: "app.secret_rotated",
      resource: id,
      ipAddress: req.ip,
    });
    res.json({ client_id: app.client_id, client_secret: clientSecret });
  }),
);

// GET /admin/audit - audit trail (most recent first)
adminRouter.get(
  "/audit",
  handle(async (req, res) => {
    const { limit, app_id: appId } = adminListQuery.parse(req.query);
    const entries = await listAudit({ appId, limit });
    res.json({ audit: entries, count: entries.length });
  }),
);

// GET /admin/tokens - all institution tokens (no decrypted values)
adminRouter.get(
  "/tokens",
  handle(async (_req, res) => {
    const tokens = await query(`
    SELECT it.id, it.app_id, a.name AS app_name, it.institution_id,
           it.institution_name, it.status, it.scopes,
           it.last_used_at, it.token_expires_at, it.created_at
    FROM institution_tokens it
    JOIN apps a ON a.id = it.app_id
    ORDER BY it.created_at DESC
    LIMIT 200
  `);
    res.json({ tokens, count: tokens.length });
  }),
);

// GET /admin/webhooks - all webhook deliveries
adminRouter.get(
  "/webhooks",
  handle(async (req, res) => {
    const { limit } = adminListQuery.parse(req.query);
    const rows = await query(
      `
    SELECT wd.id, wd.app_id, a.name AS app_name, wd.event_type,
           wd.status, wd.attempts, wd.response_code,
           wd.delivered_at, wd.created_at
    FROM webhook_deliveries wd
    JOIN apps a ON a.id = wd.app_id
    ORDER BY wd.created_at DESC LIMIT $1
  `,
      [limit],
    );
    res.json({ deliveries: rows, count: rows.length });
  }),
);
