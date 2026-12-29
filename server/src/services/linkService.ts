/**
 * Institution linking. A link session moves from pending to processing to
 * completed (or failed), and can only be claimed once.
 */
import { getInstitution } from "../adapters/institutions";
import { getLiveAdapter, LinkTokens } from "../adapters/liveAdapter";
import { config } from "../config";
import { query, queryOne } from "../db";
import { HttpError } from "../errors";
import { Institution, InstitutionId } from "../models/types";
import { generateSecret } from "../utils/crypto";
import { logger } from "../utils/logger";
import { recordAudit } from "./auditService";
import { storeToken } from "./tokenService";
import { queueWebhookEvent } from "./webhookService";

const TOKEN_TTL_MS = 60 * 60 * 1000;

export const callbackUrl = `${config.oauth.callbackBaseUrl}/v1/link/callback`;

interface Session {
  app_id: string;
  institution_id: InstitutionId;
  sandbox_mode: boolean;
}

export function sandboxTokens(institutionId: InstitutionId): LinkTokens {
  return {
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
    accessToken: `sandbox_access_${institutionId}_${generateSecret(16)}`,
    refreshToken: `sandbox_refresh_${institutionId}_${generateSecret(16)}`,
  };
}

async function setStatus(state: string, status: string): Promise<void> {
  await query(`UPDATE link_sessions SET status = $1 WHERE state = $2`, [
    status,
    state,
  ]);
}

/** Exchanges the code and stores the tokens. `code` is ignored in sandbox. */
export async function completeLink(
  state: string,
  code: string,
  ipAddress?: string,
): Promise<Institution> {
  const session = await queryOne<Session>(
    `UPDATE link_sessions s SET status = 'processing'
     FROM apps a
     WHERE s.state = $1 AND s.status = 'pending' AND s.expires_at > NOW()
       AND a.id = s.app_id AND a.is_active = true
       AND (NOT a.sandbox_mode OR $2)
     RETURNING s.app_id, s.institution_id, a.sandbox_mode`,
    [state, config.sandboxMode],
  );
  if (!session) throw new HttpError(400, "Invalid or expired link session");

  const { app_id: appId, institution_id: institutionId } = session;
  const institution = getInstitution(institutionId);
  if (!institution) throw new HttpError(400, "Unknown institution");

  try {
    const tokens = session.sandbox_mode
      ? sandboxTokens(institutionId)
      : await getLiveAdapter(institutionId).exchangeCode({
          code,
          redirectUri: callbackUrl,
        });

    await storeToken({
      appId,
      institutionId,
      institutionName: institution.name,
      expiresAt: new Date(Date.now() + TOKEN_TTL_MS),
      scopes: ["accounts", "transactions", "balances"],
      ...tokens,
    });
  } catch (error) {
    await setStatus(state, "failed");
    if (error instanceof HttpError) throw error;
    logger.warn("Code exchange failed", { error: (error as Error).message });
    throw new HttpError(502, "The institution rejected the authorization");
  }

  await setStatus(state, "completed");
  const details = {
    institution: institution.name,
    sandbox: session.sandbox_mode,
  };
  await queueWebhookEvent(appId, {
    eventType: "account.update",
    institutionId,
    appId,
    timestamp: new Date().toISOString(),
    data: { linked: true, ...details },
  });
  await recordAudit({
    appId,
    action: "institution.linked",
    resource: institutionId,
    ipAddress,
    details,
  });
  logger.info("Institution linked", { appId, institutionId });

  return institution;
}
