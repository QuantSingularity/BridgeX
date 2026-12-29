/**
 * Institution linking.
 *
 *   1. The app calls POST /link/create and receives a link_url and state.
 *   2. The user opens link_url and authorises at the institution.
 *   3. The institution redirects to GET /link/callback with a code.
 *   4. BridgeX exchanges the code, stores the tokens encrypted and notifies.
 *   5. If a registered redirect_uri was given, the browser is sent back to it.
 *
 * Sandbox apps skip steps 2 and 3: the link completes during step 1.
 */
import { Router } from "express";
import { randomUUID } from "crypto";
import { getInstitution } from "../adapters/institutions";
import { getLiveAdapter } from "../adapters/liveAdapter";
import { config } from "../config";
import { query, queryOne } from "../db";
import { handle, HttpError } from "../errors";
import { findAppByCredentials } from "../services/appService";
import { recordAudit } from "../services/auditService";
import { callbackUrl, completeLink } from "../services/linkService";
import { revokeToken } from "../services/tokenService";
import { linkRateLimit } from "../middleware/rateLimit";
import { InstitutionId } from "../models/types";
import { renderPage } from "../utils/html";
import {
  authorizeQuery,
  callbackQuery,
  createLinkBody,
  credentialsBody,
  institutionId as institutionIdSchema,
  linkStatusBody,
} from "../validation";
import { assertSandboxAllowed } from "../middleware/auth";

const SESSION_TTL_MS = 10 * 60 * 1000;

export const linkRouter = Router();
linkRouter.use(linkRateLimit);

function resultUrl(
  redirectUri: string,
  state: string,
  status: "completed" | "failed",
): string {
  const url = new URL(redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("status", status);
  return url.toString();
}

async function requireApp(clientId: string, clientSecret: string) {
  const app = await findAppByCredentials(clientId, clientSecret);
  if (!app) throw new HttpError(401, "Invalid credentials");
  assertSandboxAllowed(app.sandbox_mode);
  return app;
}

linkRouter.post(
  "/create",
  handle(async (req, res) => {
    const body = createLinkBody.parse(req.body);
    const app = await requireApp(body.client_id, body.client_secret);
    const institutionId = body.institution_id;

    const redirectUri = body.redirect_uri ?? null;
    if (redirectUri && !app.redirect_uris.includes(redirectUri)) {
      throw new HttpError(400, "redirect_uri is not registered for this app");
    }

    // Fail before creating a session if live access is not configured.
    if (!app.sandbox_mode) getLiveAdapter(institutionId);

    const state = randomUUID();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await query(
      `INSERT INTO link_sessions
         (app_id, institution_id, state, status, expires_at, redirect_uri)
       VALUES ($1, $2, $3, 'pending', $4, $5)`,
      [app.id, institutionId, state, expiresAt, redirectUri],
    );

    if (app.sandbox_mode) await completeLink(state, "sandbox", req.ip);

    res.status(201).json({
      link_url: `${config.oauth.callbackBaseUrl}/v1/link/authorize?state=${state}`,
      state,
      expires_at: expiresAt.toISOString(),
      institution: getInstitution(institutionId),
      sandbox: app.sandbox_mode,
      message: app.sandbox_mode
        ? "Sandbox mode: the link is already complete."
        : "Direct the user to link_url to authorize.",
    });
  }),
);

linkRouter.get(
  "/authorize",
  handle(async (req, res) => {
    const { state } = authorizeQuery.parse(req.query);
    const session = await queryOne<{
      institution_id: InstitutionId;
      status: string;
      redirect_uri: string | null;
    }>(
      `SELECT institution_id, status, redirect_uri FROM link_sessions
       WHERE state = $1 AND expires_at > NOW()`,
      [state],
    );
    if (!session) throw new HttpError(400, "Invalid or expired link session");

    if (session.status === "completed") {
      if (session.redirect_uri) {
        res.redirect(resultUrl(session.redirect_uri, state, "completed"));
        return;
      }
      res.send(
        renderPage({
          title: "Connected",
          message: "This link is complete. You can close this window.",
        }),
      );
      return;
    }
    if (session.status !== "pending") {
      throw new HttpError(400, "Link session already used");
    }

    res.redirect(
      getLiveAdapter(session.institution_id).buildAuthorizationUrl({
        state,
        redirectUri: callbackUrl,
      }),
    );
  }),
);

linkRouter.get(
  "/callback",
  handle(async (req, res) => {
    const { state, code, error } = callbackQuery.parse(req.query);
    const session = await queryOne<{
      status: string;
      redirect_uri: string | null;
    }>(`SELECT status, redirect_uri FROM link_sessions WHERE state = $1`, [
      state,
    ]);
    // Only a session still awaiting its callback may redirect.
    const returnTo =
      session?.status === "pending" ? session.redirect_uri : null;

    const finish = (status: "completed" | "failed", title: string) => {
      if (returnTo) {
        res.redirect(resultUrl(returnTo, state, status));
        return;
      }
      res.send(renderPage({ title, message: "You can close this window." }));
    };

    if (error) {
      await query(
        `UPDATE link_sessions SET status = 'failed'
         WHERE state = $1 AND status = 'pending'`,
        [state],
      );
      finish("failed", "Not connected");
      return;
    }
    if (!code) throw new HttpError(400, "Missing authorization code");

    try {
      const institution = await completeLink(state, code, req.ip);
      finish("completed", `Connected to ${institution.name}`);
    } catch (failure) {
      const rejected = failure instanceof HttpError && failure.status === 502;
      if (!returnTo || !rejected) throw failure;
      finish("failed", "Not connected");
    }
  }),
);

linkRouter.post(
  "/status",
  handle(async (req, res) => {
    const { state } = linkStatusBody.parse(req.body);
    const session = await queryOne<{ status: string; institution_id: string }>(
      `SELECT status, institution_id FROM link_sessions WHERE state = $1`,
      [state],
    );
    if (!session) throw new HttpError(404, "Session not found");
    res.json({ state, ...session });
  }),
);

linkRouter.delete(
  "/:institutionId",
  handle(async (req, res) => {
    const body = credentialsBody.parse(req.body);
    const app = await requireApp(body.client_id, body.client_secret);
    const institutionId = institutionIdSchema.parse(req.params.institutionId);

    const ok = await revokeToken(app.id, institutionId);
    if (ok) {
      await recordAudit({
        appId: app.id,
        action: "institution.revoked",
        resource: institutionId,
        ipAddress: req.ip,
      });
    }
    res.status(ok ? 200 : 404).json({ ok, institution_id: institutionId });
  }),
);
