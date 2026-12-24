/**
 * Sandbox data generator.
 *
 * Output is deterministic per app and institution. Each transaction is derived
 * from its account and calendar date, so its ID, date and amount stay the same
 * from one day to the next while the history window rolls forward.
 */
import crypto from "crypto";
import { v5 as uuidv5 } from "uuid";
import { Account, Balance, InstitutionId, Transaction } from "../models/types";
import { INSTITUTIONS } from "./institutions";

const UUID_NS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const DAY_MS = 86_400_000;
const CREDIT_LIMIT = 5000;
const REFUND_PROBABILITY = 0.12;

/** A stable pseudo-random number in [0, 1) for the given labels. */
function random(...labels: (string | number)[]): number {
  const digest = crypto.createHash("sha256").update(labels.join(":")).digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

const money = (value: number) => Math.round(value * 100) / 100;

const ACCOUNT_NAMES: Record<InstitutionId, string[]> = {
  chase: ["Chase Total Checking", "Chase Savings", "Chase Freedom Credit Card"],
  wells_fargo: ["Everyday Checking", "Way2Save Savings", "Active Cash Card"],
  bank_of_america: [
    "Advantage Banking",
    "Rewards Savings",
    "Customized Cash Rewards",
  ],
  barclays: [
    "Barclays Current Account",
    "Rainy Day Saver",
    "Barclays Rewards Visa",
  ],
  revolut: ["Revolut Current", "Revolut Savings Vault", "Revolut Premium"],
};

interface Merchant {
  name: string;
  category: [string, string];
  range: [number, number];
  channel: Transaction["paymentChannel"];
}

const merchant = (
  name: string,
  category: [string, string],
  range: [number, number],
  channel: Transaction["paymentChannel"],
): Merchant => ({ name, category, range, channel });

const DINING: [string, string] = ["Food and Drink", "Restaurants"];
const GROCERY: [string, string] = ["Groceries", "Supermarkets"];
const RIDES: [string, string] = ["Transportation", "Ride Share"];
const STREAMING: [string, string] = ["Entertainment", "Streaming Services"];
const RETAIL: [string, string] = ["Shopping", "General Merchandise"];

const MERCHANTS: Merchant[] = [
  merchant("Amazon", ["Shopping", "Online Marketplaces"], [8, 180], "online"),
  merchant("Whole Foods", GROCERY, [12, 160], "in_store"),
  merchant("Starbucks", DINING, [3, 18], "in_store"),
  merchant("Netflix", STREAMING, [10, 23], "online"),
  merchant("Uber", RIDES, [7, 55], "online"),
  merchant("Spotify", STREAMING, [10, 18], "online"),
  merchant("Apple", RETAIL, [1, 250], "online"),
  merchant("Shell", ["Transportation", "Fuel"], [25, 95], "in_store"),
  merchant("Target", RETAIL, [10, 140], "in_store"),
  merchant("Walmart", RETAIL, [8, 150], "in_store"),
  merchant("Delta Airlines", ["Travel", "Airlines"], [120, 650], "online"),
  merchant("Airbnb", ["Travel", "Lodging"], [90, 500], "online"),
  merchant("DoorDash", DINING, [15, 60], "online"),
  merchant("Lyft", RIDES, [7, 50], "online"),
  merchant(
    "Home Depot",
    ["Shopping", "Home Improvement"],
    [10, 220],
    "in_store",
  ),
  merchant("Costco", GROCERY, [30, 260], "in_store"),
  merchant("CVS Pharmacy", ["Healthcare", "Pharmacies"], [5, 70], "in_store"),
  merchant("AT&T", ["Utilities", "Telephone"], [40, 120], "online"),
];

const ACCOUNT_TYPES: Account["type"][] = ["checking", "savings", "credit"];

export function generateAccounts(
  institutionId: InstitutionId,
  appId: string,
): Account[] {
  const institution = INSTITUTIONS[institutionId];
  const currency = institution.country === "GB" ? "GBP" : "USD";

  return ACCOUNT_NAMES[institutionId].map((name, index) => {
    const id = uuidv5(`${institutionId}:${appId}:account:${index}`, UUID_NS);
    return {
      id,
      institutionId,
      institutionName: institution.name,
      name,
      officialName: `${name} Account`,
      type: ACCOUNT_TYPES[index] ?? "checking",
      subtype: null,
      currency,
      mask: String(1000 + Math.floor(random(id, "mask") * 9000)),
      status: "active",
    };
  });
}

/**
 * Balances follow this month's activity: an opening amount per account, less
 * what was spent since the first of the month. Savings accounts do not move.
 */
export function generateBalances(
  accounts: Account[],
  now = new Date(),
): Balance[] {
  const activity = generateTransactions(accounts, now.getUTCDate(), now);

  return accounts.map((account) => {
    const roll = random(account.id, "balance");
    const isCredit = account.type === "credit";
    const spent =
      account.type === "savings"
        ? 0
        : activity
            .filter((txn) => txn.accountId === account.id)
            .reduce((sum, txn) => sum + txn.amount, 0);
    const current = money(
      isCredit
        ? -Math.max(1, 200 + roll * 1800 + spent)
        : Math.max(0, 5000 + roll * 20000 - spent),
    );
    return {
      accountId: account.id,
      current,
      available: money(isCredit ? CREDIT_LIMIT + current : current * 0.98),
      limit: isCredit ? CREDIT_LIMIT : null,
      currency: account.currency,
      updatedAt: new Date().toISOString(),
    };
  });
}

function transaction(
  account: Account,
  date: string,
  index: number,
  pending: boolean,
): Transaction {
  const roll = (field: string) => random(account.id, date, index, field);
  const { name, category, range, channel } =
    MERCHANTS[Math.floor(roll("merchant") * MERCHANTS.length)];
  const [min, max] = range;
  const amount = money(min + roll("amount") * (max - min));
  const isRefund = roll("refund") < REFUND_PROBABILITY;

  return {
    id: uuidv5(`${account.id}:txn:${date}:${index}`, UUID_NS),
    accountId: account.id,
    institutionId: account.institutionId,
    amount: isRefund ? -amount : amount,
    currency: account.currency,
    description: `${name} ${isRefund ? "Refund" : "Purchase"}`,
    merchantName: name,
    category,
    subcategory: category[1],
    type: isRefund ? "credit" : "debit",
    status: pending ? "pending" : "posted",
    date,
    authorizedDate: date,
    location: null,
    paymentChannel: channel,
  };
}

/** Newest first. Each account has zero to two transactions per day. */
export function generateTransactions(
  accounts: Account[],
  days = 90,
  now = new Date(),
): Transaction[] {
  const transactions: Transaction[] = [];

  for (let daysAgo = 0; daysAgo < days; daysAgo++) {
    const date = new Date(now.getTime() - daysAgo * DAY_MS)
      .toISOString()
      .slice(0, 10);
    for (const account of accounts) {
      const roll = random(account.id, date, "count");
      const count = roll < 0.65 ? 0 : roll < 0.95 ? 1 : 2;
      for (let index = 0; index < count; index++) {
        transactions.push(transaction(account, date, index, daysAgo === 0));
      }
    }
  }

  return transactions;
}
