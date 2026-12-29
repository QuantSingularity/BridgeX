import { Request } from "express";
import { config } from "../config";
import { queryOne } from "../db";
import { handle, HttpError } from "../errors";
import { findAppByCredentials } from "../services/appService";
import { hashSecret, safeEqual } from "../utils/crypto";

export interface AuthedRequest extends Request {
  app_id?: string;
  client_id?: string;
  sandbox?: boolean;
  /** Administrator name, or "root" for ADMIN_API_KEY. */
  actor?: string;
}

/** SANDBOX_MODE=false turns every sandbox app off. */
export function assertSandboxAllowed(sandboxApp: boolean): void {
  if (sandboxApp && !config.sandboxMode) {
    throw new HttpError(403, "Sandbox apps are disabled on this server");
  }
}

/** Reads credentials from Basic auth or the X-Client-Id and X-Client-Secret headers. */
function readCredentials(req: Request): [string, string] | null {
  const header = req.get("authorization");
  if (header?.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator > 0) {
      return [decoded.slice(0, separator), decoded.slice(separator + 1)];
    }
  }
  const id = req.get("x-client-id");
  const secret = req.get("x-client-secret");
  return id && secret ? [id, secret] : null;
}

export const authenticate = handle<AuthedRequest>(async (req, _res, next) => {
  const credentials = readCredentials(req);
  if (!credentials) throw new HttpError(401, "Missing credentials");

  const app = await findAppByCredentials(...credentials);
  if (!app) throw new HttpError(401, "Invalid credentials");
  assertSandboxAllowed(app.sandbox_mode);

  req.app_id = app.id;
  req.client_id = app.client_id;
  req.sandbox = app.sandbox_mode;
  next();
});

async function adminName(key: string): Promise<string | null> {
  if (safeEqual(key, config.admin.apiKey)) return "root";
  const user = await queryOne<{ name: string }>(
    `SELECT name FROM admin_users WHERE key_hash = $1 AND is_active`,
    [hashSecret(key)],
  );
  return user?.name ?? null;
}

export const requireAdmin = handle<AuthedRequest>(async (req, _res, next) => {
  if (!config.admin.apiKey) {
    throw new HttpError(503, "Admin API is disabled: set ADMIN_API_KEY");
  }
  const provided = req.get("x-admin-key");
  const actor = provided ? await adminName(provided) : null;
  if (!actor) throw new HttpError(401, "Invalid admin key");
  req.actor = actor;
  next();
});

/** Managing administrators takes the root key. */
export const requireRoot = handle<AuthedRequest>(async (req, _res, next) => {
  if (req.actor !== "root") {
    throw new HttpError(403, "Only the root admin key can do this");
  }
  next();
});
