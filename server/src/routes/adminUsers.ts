/** Named administrator keys. Only the root key may manage them. */
import { Router } from "express";
import { query } from "../db";
import { handle, HttpError } from "../errors";
import type { AuthedRequest } from "../middleware/auth";
import { recordAudit } from "../services/auditService";
import { generateSecret, hashSecret } from "../utils/crypto";
import { createAdminBody, idParam } from "../validation";

const UNIQUE_VIOLATION = "23505";

export const adminUsersRouter = Router();

adminUsersRouter.get(
  "/",
  handle(async (_req, res) => {
    const users = await query(
      `SELECT id, name, is_active, created_at FROM admin_users ORDER BY name`,
    );
    res.json({ users, count: users.length });
  }),
);

adminUsersRouter.post(
  "/",
  handle<AuthedRequest>(async (req, res) => {
    const { name } = createAdminBody.parse(req.body);
    const key = generateSecret(32);

    const [user] = await query<{ id: string; name: string }>(
      `INSERT INTO admin_users (name, key_hash) VALUES ($1, $2)
       RETURNING id, name, created_at`,
      [name, hashSecret(key)],
    ).catch((error: { code?: string }) => {
      if (error.code === UNIQUE_VIOLATION) {
        throw new HttpError(409, "That name is already taken");
      }
      throw error;
    });

    await recordAudit({
      actor: req.actor,
      action: "admin.created",
      resource: user.id,
      ipAddress: req.ip,
      details: { name },
    });
    res.status(201).json({
      ...user,
      key,
      note: "Store this key securely. It will not be shown again.",
    });
  }),
);

adminUsersRouter.delete(
  "/:id",
  handle<AuthedRequest>(async (req, res) => {
    const { id } = idParam.parse(req.params);
    const [user] = await query(
      `UPDATE admin_users SET is_active = false WHERE id = $1 RETURNING id`,
      [id],
    );
    if (!user) throw new HttpError(404, "Admin user not found");

    await recordAudit({
      actor: req.actor,
      action: "admin.revoked",
      resource: id,
      ipAddress: req.ip,
    });
    res.status(204).end();
  }),
);
