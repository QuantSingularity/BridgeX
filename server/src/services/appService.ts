import { queryOne } from "../db";
import { hashSecret, safeEqual } from "../utils/crypto";

export interface AppIdentity {
  id: string;
  client_id: string;
  sandbox_mode: boolean;
  redirect_uris: string[];
}

/** Returns the active app matching the credentials, or null. */
export async function findAppByCredentials(
  clientId: string,
  clientSecret: string,
): Promise<AppIdentity | null> {
  const row = await queryOne<AppIdentity & { client_secret_hash: string }>(
    `SELECT id, client_id, sandbox_mode, redirect_uris, client_secret_hash
     FROM apps WHERE client_id = $1 AND is_active = true`,
    [clientId],
  );
  if (!row || !safeEqual(hashSecret(clientSecret), row.client_secret_hash)) {
    return null;
  }
  const { id, client_id, sandbox_mode, redirect_uris } = row;
  return { id, client_id, sandbox_mode, redirect_uris };
}
