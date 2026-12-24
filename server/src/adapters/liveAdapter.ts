/**
 * Live adapter registry.
 *
 * Sandbox data comes from adapters/sandbox.ts. Real institutions need per-bank
 * OAuth credentials that cannot ship in an open-source repo, so live support is
 * opt-in: register an adapter at boot. Without one, live apps cannot create or
 * complete a link.
 */
import { HttpError } from "../errors";
import { Account, Balance, InstitutionId, Transaction } from "../models/types";

export interface LinkTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: Date;
}

export interface LiveInstitutionAdapter {
  /** URL of the institution's consent screen. */
  buildAuthorizationUrl(params: { state: string; redirectUri: string }): string;
  /** Exchanges an authorization code. Must reject invalid codes. */
  exchangeCode(params: {
    code: string;
    redirectUri: string;
  }): Promise<LinkTokens>;
  /** Omit if the institution does not issue refresh tokens. */
  refreshTokens?(refreshToken: string): Promise<LinkTokens>;
  getAccounts(accessToken: string): Promise<Account[]>;
  getBalances(accessToken: string, accounts: Account[]): Promise<Balance[]>;
  getTransactions(
    accessToken: string,
    accounts: Account[],
    options: { startDate?: string; endDate?: string; accountId?: string },
  ): Promise<Transaction[]>;
}

const registry: Partial<Record<InstitutionId, LiveInstitutionAdapter>> = {};

export function registerLiveAdapter(
  institutionId: InstitutionId,
  adapter: LiveInstitutionAdapter,
): void {
  registry[institutionId] = adapter;
}

export function getLiveAdapter(
  institutionId: InstitutionId,
): LiveInstitutionAdapter {
  const adapter = registry[institutionId];
  if (!adapter) {
    throw new HttpError(
      501,
      `Live access for "${institutionId}" is not configured. ` +
        `Register a LiveInstitutionAdapter or use a sandbox app.`,
    );
  }
  return adapter;
}
