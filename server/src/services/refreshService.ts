/** Renews access tokens shortly before they expire. */
import { getLiveAdapter, LinkTokens } from "../adapters/liveAdapter";
import { query } from "../db";
import { InstitutionId } from "../models/types";
import { decrypt, encrypt } from "../utils/crypto";
import { logger } from "../utils/logger";
import { sandboxTokens } from "./linkService";

const LEAD_MS = 5 * 60 * 1000;

interface Due {
  id: string;
  institution_id: InstitutionId;
  encrypted_refresh_token: string;
  sandbox_mode: boolean;
}

/** Leases tokens so only one worker uses a (possibly single-use) refresh token. */
function claimExpiring(): Promise<Due[]> {
  return query<Due>(
    `UPDATE institution_tokens t SET refresh_after = NOW() + INTERVAL '1 minute'
     FROM apps a
     WHERE a.id = t.app_id AND t.id IN (
       SELECT t2.id FROM institution_tokens t2
       JOIN apps a2 ON a2.id = t2.app_id AND a2.is_active
       WHERE t2.status = 'active'
         AND t2.encrypted_refresh_token IS NOT NULL
         AND t2.token_expires_at <= NOW() + $1 * INTERVAL '1 millisecond'
         AND (t2.refresh_after IS NULL OR t2.refresh_after <= NOW())
       ORDER BY t2.token_expires_at
       LIMIT 50
       FOR UPDATE OF t2 SKIP LOCKED
     )
     RETURNING t.id, t.institution_id, t.encrypted_refresh_token, a.sandbox_mode`,
    [LEAD_MS],
  );
}

async function requestTokens(token: Due): Promise<LinkTokens | null> {
  if (token.sandbox_mode) return sandboxTokens(token.institution_id);
  const adapter = getLiveAdapter(token.institution_id);
  if (!adapter.refreshTokens) return null;
  return adapter.refreshTokens(decrypt(token.encrypted_refresh_token));
}

async function release(id: string): Promise<void> {
  await query(
    `UPDATE institution_tokens SET refresh_after = NULL WHERE id = $1`,
    [id],
  );
}

async function refresh(token: Due): Promise<boolean> {
  try {
    const next = await requestTokens(token);
    if (!next) {
      await release(token.id);
      return false;
    }
    // Matching the old refresh token avoids overwriting a re-link or revocation.
    const updated = await query(
      `UPDATE institution_tokens
       SET encrypted_access_token = $1,
           encrypted_refresh_token = COALESCE($2, encrypted_refresh_token),
           token_expires_at = $3, refresh_after = NULL,
           last_refreshed_at = NOW(), updated_at = NOW()
       WHERE id = $4 AND status = 'active' AND encrypted_refresh_token = $5
       RETURNING id`,
      [
        encrypt(next.accessToken),
        next.refreshToken ? encrypt(next.refreshToken) : null,
        next.expiresAt ?? null,
        token.id,
        token.encrypted_refresh_token,
      ],
    );
    return updated.length > 0;
  } catch (error) {
    // Released so the expiry sweep can act if the token has already lapsed.
    await release(token.id);
    logger.warn("Token refresh failed", {
      tokenId: token.id,
      error: (error as Error).message,
    });
    return false;
  }
}

export async function refreshExpiringTokens(): Promise<number> {
  const results = await Promise.all((await claimExpiring()).map(refresh));
  return results.filter(Boolean).length;
}
