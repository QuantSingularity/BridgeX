/**
 * Live adapter for the TrueLayer Data API (UK open banking).
 *
 * https://docs.truelayer.com/docs/account-and-card-data
 *
 * Accounts and cards are separate resources there, and their transaction
 * amounts use opposite signs. Both are normalized here to BridgeX's
 * convention: a positive amount is money going out.
 */
import axios from "axios";
import { HttpError } from "../errors";
import { Account, Balance, InstitutionId, Transaction } from "../models/types";
import { logger } from "../utils/logger";
import { getInstitution } from "./institutions";
import {
  LinkTokens,
  LiveInstitutionAdapter,
  registerLiveAdapter,
} from "./liveAdapter";

const HOSTS = {
  sandbox: {
    auth: "https://auth.truelayer-sandbox.com",
    api: "https://api.truelayer-sandbox.com",
  },
  live: {
    auth: "https://auth.truelayer.com",
    api: "https://api.truelayer.com",
  },
};

const SCOPES = "info accounts balance transactions cards offline_access";
const DEFAULT_HISTORY_DAYS = 90;
const DAY_MS = 86_400_000;

export interface TrueLayerConfig {
  clientId: string;
  clientSecret: string;
  environment: keyof typeof HOSTS;
  /** TrueLayer provider IDs offered for each BridgeX institution. */
  providers: Partial<Record<InstitutionId, string>>;
  /** Replaces TrueLayer's hosts. For tests. */
  hosts?: { auth: string; api: string };
}

interface RawAccount {
  account_id: string;
  account_type?: string;
  display_name?: string;
  currency: string;
  account_number?: { number?: string; iban?: string };
  partial_card_number?: string;
}

interface RawBalance {
  currency: string;
  current: number;
  available?: number;
  credit_limit?: number;
  update_timestamp?: string;
}

interface RawTransaction {
  transaction_id: string;
  normalised_provider_transaction_id?: string;
  timestamp: string;
  description?: string;
  merchant_name?: string;
  transaction_category?: string;
  transaction_classification?: string[];
  amount: number;
  currency: string;
}

const day = (value: Date) => value.toISOString().slice(0, 10);

/** Cards are the only accounts this adapter reports as credit. */
const resource = (account: Account) =>
  account.type === "credit" ? "cards" : "accounts";

function toAccount(
  institutionId: InstitutionId,
  raw: RawAccount,
  isCard: boolean,
): Account {
  const institution = getInstitution(institutionId)!;
  const number =
    raw.partial_card_number ??
    raw.account_number?.number ??
    raw.account_number?.iban ??
    "";
  const name = raw.display_name || (isCard ? "Card" : "Account");
  const savings = raw.account_type?.endsWith("SAVINGS");
  return {
    id: raw.account_id,
    institutionId,
    institutionName: institution.name,
    name,
    officialName: null,
    type: isCard ? "credit" : savings ? "savings" : "checking",
    subtype: raw.account_type?.toLowerCase() ?? null,
    currency: raw.currency,
    mask: number.slice(-4),
    status: "active",
  };
}

export function createTrueLayerAdapter(
  institutionId: InstitutionId,
  settings: TrueLayerConfig,
): LiveInstitutionAdapter {
  const hosts = settings.hosts ?? HOSTS[settings.environment];
  const http = axios.create({ timeout: 15_000, maxRedirects: 0 });

  async function token(grant: Record<string, string>): Promise<LinkTokens> {
    const { data } = await http.post(
      `${hosts.auth}/connect/token`,
      new URLSearchParams({
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        ...grant,
      }),
    );
    if (!data?.access_token) throw new Error("No access token returned");
    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      expiresAt: new Date(Date.now() + Number(data.expires_in ?? 3600) * 1000),
    };
  }

  /**
   * `results` of a Data API call. `optional` covers banks that have no such
   * resource, which is common for cards.
   */
  async function results<T>(
    accessToken: string,
    path: string,
    optional = false,
    params?: Record<string, string>,
  ): Promise<T[]> {
    try {
      const { data } = await http.get(`${hosts.api}/data/v1${path}`, {
        headers: { Authorization: `Bearer ${accessToken}` },
        params,
      });
      return data?.results ?? [];
    } catch (error) {
      const status = axios.isAxiosError(error)
        ? error.response?.status
        : undefined;
      if (optional && (status === 501 || status === 403)) return [];
      logger.warn("TrueLayer request failed", { institutionId, status });
      throw new HttpError(502, "The institution request failed");
    }
  }

  return {
    buildAuthorizationUrl({ state, redirectUri }) {
      const url = new URL(`${hosts.auth}/`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: settings.clientId,
        redirect_uri: redirectUri,
        scope: SCOPES,
        state,
        providers: settings.providers[institutionId]!,
      }).toString();
      return url.toString();
    },

    exchangeCode: ({ code, redirectUri }) =>
      token({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
      }),

    async refreshTokens(refreshToken) {
      const next = await token({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
      return { ...next, refreshToken: next.refreshToken ?? refreshToken };
    },

    async getAccounts(accessToken) {
      const [accounts, cards] = await Promise.all([
        results<RawAccount>(accessToken, "/accounts", true),
        results<RawAccount>(accessToken, "/cards", true),
      ]);
      return [
        ...accounts.map((raw) => toAccount(institutionId, raw, false)),
        ...cards.map((raw) => toAccount(institutionId, raw, true)),
      ];
    },

    async getBalances(accessToken, accounts) {
      return Promise.all(
        accounts.map(async (account): Promise<Balance> => {
          const [raw] = await results<RawBalance>(
            accessToken,
            `/${resource(account)}/${encodeURIComponent(account.id)}/balance`,
          );
          if (!raw) {
            throw new HttpError(502, "The institution returned no balance");
          }
          const isCard = account.type === "credit";
          return {
            accountId: account.id,
            // A card's balance is what is owed, which BridgeX shows as negative.
            current: isCard ? 0 - raw.current : raw.current,
            available: raw.available ?? null,
            limit: raw.credit_limit ?? null,
            currency: raw.currency,
            updatedAt: raw.update_timestamp ?? new Date().toISOString(),
          };
        }),
      );
    },

    async getTransactions(accessToken, accounts, options) {
      const today = day(new Date());
      // TrueLayer rejects ranges that reach into the future.
      const to =
        options.endDate && options.endDate < today ? options.endDate : today;
      const from =
        options.startDate ??
        day(new Date(Date.parse(to) - DEFAULT_HISTORY_DAYS * DAY_MS));
      if (from > to) return [];

      const wanted = accounts.filter(
        (a) => !options.accountId || a.id === options.accountId,
      );
      const perAccount = await Promise.all(
        wanted.map(async (account) => {
          const rows = await results<RawTransaction>(
            accessToken,
            `/${resource(account)}/${encodeURIComponent(account.id)}/transactions`,
            false,
            { from, to },
          );
          const sign = account.type === "credit" ? 1 : -1;
          return rows.map((raw): Transaction => {
            const amount = sign * raw.amount;
            const category = raw.transaction_classification?.length
              ? raw.transaction_classification
              : raw.transaction_category
                ? [raw.transaction_category]
                : [];
            const date = raw.timestamp.slice(0, 10);
            return {
              // Stays the same between requests, unlike transaction_id at
              // some banks.
              id: raw.normalised_provider_transaction_id ?? raw.transaction_id,
              accountId: account.id,
              institutionId,
              amount,
              currency: raw.currency,
              description: raw.description ?? "",
              merchantName: raw.merchant_name ?? null,
              category,
              subcategory: category[1] ?? null,
              type: amount > 0 ? "debit" : "credit",
              status: "posted",
              date,
              authorizedDate: date,
              location: null,
              paymentChannel: "other",
            };
          });
        }),
      );
      return perAccount.flat();
    },
  };
}

/** Registers an adapter for every institution that has a provider ID. */
export function registerTrueLayer(settings: TrueLayerConfig): InstitutionId[] {
  const ids = (Object.keys(settings.providers) as InstitutionId[]).filter(
    (id) => settings.providers[id],
  );
  for (const id of ids) {
    registerLiveAdapter(id, createTrueLayerAdapter(id, settings));
  }
  return ids;
}
