/**
 * Unified data access. Both modes require an active link: sandbox apps are
 * served mock data, live apps go through the registered adapter.
 */
import { getLiveAdapter } from "../adapters/liveAdapter";
import {
  generateAccounts,
  generateBalances,
  generateTransactions,
} from "../adapters/sandbox";
import { HttpError } from "../errors";
import { Account, Balance, InstitutionId, Transaction } from "../models/types";
import { getDecryptedToken, listActiveInstitutions } from "./tokenService";

export interface DataContext {
  appId: string;
  sandbox: boolean;
  /** Set by scheduled jobs, so their reads do not count as app usage. */
  background?: boolean;
}

export interface TransactionFilters {
  accountId?: string;
  startDate?: string;
  endDate?: string;
  count: number;
  offset: number;
}

async function requireToken(
  { appId, background }: DataContext,
  institutionId: InstitutionId,
): Promise<string> {
  const token = await getDecryptedToken(appId, institutionId, {
    markUsed: !background,
  });
  if (!token) {
    throw new HttpError(404, `No active link for ${institutionId}`);
  }
  return token.accessToken;
}

async function accountsFor(
  context: DataContext,
  institutionId: InstitutionId,
): Promise<{ accessToken: string; accounts: Account[] }> {
  const { appId, sandbox } = context;
  const accessToken = await requireToken(context, institutionId);
  const accounts = sandbox
    ? generateAccounts(institutionId, appId)
    : await getLiveAdapter(institutionId).getAccounts(accessToken);
  return { accessToken, accounts };
}

/** Runs a query for one institution, or for every linked one. */
async function acrossInstitutions<T>(
  appId: string,
  institutionId: InstitutionId | undefined,
  query: (id: InstitutionId) => Promise<T[]>,
): Promise<T[]> {
  const ids = institutionId
    ? [institutionId]
    : await listActiveInstitutions(appId);
  return (await Promise.all(ids.map(query))).flat();
}

export function getAccounts(
  context: DataContext,
  institutionId?: InstitutionId,
): Promise<Account[]> {
  return acrossInstitutions(context.appId, institutionId, async (id) => {
    return (await accountsFor(context, id)).accounts;
  });
}

export function getBalances(
  context: DataContext,
  institutionId?: InstitutionId,
): Promise<Balance[]> {
  return acrossInstitutions(context.appId, institutionId, async (id) => {
    const { accessToken, accounts } = await accountsFor(context, id);
    return context.sandbox
      ? generateBalances(accounts)
      : getLiveAdapter(id).getBalances(accessToken, accounts);
  });
}

/** Filters and paginates over the combined, date-sorted result set. */
export async function getTransactions(
  context: DataContext,
  institutionId: InstitutionId | undefined,
  filters: TransactionFilters,
): Promise<{ transactions: Transaction[]; total: number }> {
  const { accountId, startDate, endDate, count, offset } = filters;

  const all = await acrossInstitutions(
    context.appId,
    institutionId,
    async (id) => {
      const { accessToken, accounts } = await accountsFor(context, id);
      return context.sandbox
        ? generateTransactions(accounts)
        : getLiveAdapter(id).getTransactions(accessToken, accounts, {
            accountId,
            startDate,
            endDate,
          });
    },
  );

  const matching = all
    .filter(
      (txn) =>
        (!accountId || txn.accountId === accountId) &&
        (!startDate || txn.date >= startDate) &&
        (!endDate || txn.date <= endDate),
    )
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  return {
    transactions: matching.slice(offset, offset + count),
    total: matching.length,
  };
}
