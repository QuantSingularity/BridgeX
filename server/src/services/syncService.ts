/**
 * Detects new transactions and changed balances on linked institutions and
 * queues `transactions.new` and `balance.update` webhooks. The first pass over
 * a link records a baseline without sending anything.
 */
import { config } from "../config";
import { query, transaction } from "../db";
import { InstitutionId, WebhookEvent } from "../models/types";
import { hashSecret } from "../utils/crypto";
import { logger } from "../utils/logger";
import { getBalances, getTransactions } from "./dataService";
import { queueWebhookEvent } from "./webhookService";

const LOOKBACK_DAYS = 14;
const MAX_IDS_PER_EVENT = 100;

interface Link {
  id: string;
  app_id: string;
  institution_id: InstitutionId;
  sandbox_mode: boolean;
  sync_transaction_ids: string[] | null;
  sync_balance_hash: string | null;
}

/** Leases due links for apps that have somewhere to send events. */
function claimDueLinks(): Promise<Link[]> {
  return query<Link>(
    `UPDATE institution_tokens t
     SET next_sync_at = NOW() + $1 * INTERVAL '1 millisecond'
     FROM apps a
     WHERE a.id = t.app_id AND t.id IN (
       SELECT t2.id FROM institution_tokens t2
       JOIN apps a2 ON a2.id = t2.app_id
       WHERE t2.status = 'active' AND a2.is_active AND a2.webhook_url IS NOT NULL
         AND (NOT a2.sandbox_mode OR $2)
         AND (t2.token_expires_at IS NULL OR t2.token_expires_at > NOW())
         AND (t2.next_sync_at IS NULL OR t2.next_sync_at <= NOW())
       ORDER BY t2.next_sync_at NULLS FIRST
       LIMIT 50
       FOR UPDATE OF t2 SKIP LOCKED
     )
     RETURNING t.id, t.app_id, t.institution_id, t.sync_transaction_ids,
               t.sync_balance_hash, a.sandbox_mode`,
    [config.sync.intervalMs, config.sandboxMode],
  );
}

async function syncLink(link: Link): Promise<void> {
  const context = {
    appId: link.app_id,
    sandbox: link.sandbox_mode,
    background: true,
  };
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000)
    .toISOString()
    .slice(0, 10);

  const [balances, { transactions }] = await Promise.all([
    getBalances(context, link.institution_id),
    getTransactions(context, link.institution_id, {
      startDate: since,
      count: 10_000,
      offset: 0,
    }),
  ]);
  const ids = transactions.map((txn) => txn.id);
  const balanceHash = hashSecret(
    JSON.stringify(
      balances
        .map((b) => [b.accountId, b.current, b.available])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ),
  );

  const events: Pick<WebhookEvent, "eventType" | "data">[] = [];
  if (link.sync_balance_hash !== null) {
    const seen = new Set(link.sync_transaction_ids);
    const added = ids.filter((id) => !seen.has(id));
    if (added.length > 0) {
      events.push({
        eventType: "transactions.new",
        data: {
          count: added.length,
          transaction_ids: added.slice(0, MAX_IDS_PER_EVENT),
        },
      });
    }
    if (balanceHash !== link.sync_balance_hash) {
      events.push({
        eventType: "balance.update",
        data: { account_ids: balances.map((b) => b.accountId) },
      });
    }
  }

  // The new baseline and its events are saved together, or not at all.
  await transaction(async (run) => {
    const updated = await run(
      `UPDATE institution_tokens
       SET sync_transaction_ids = $1, sync_balance_hash = $2
       WHERE id = $3 AND status = 'active' RETURNING id`,
      [ids, balanceHash, link.id],
    );
    if (updated.length === 0) return;
    for (const event of events) {
      await queueWebhookEvent(
        link.app_id,
        {
          ...event,
          institutionId: link.institution_id,
          appId: link.app_id,
          timestamp: new Date().toISOString(),
        },
        run,
      );
    }
  });
}

export async function syncLinkedInstitutions(): Promise<void> {
  const links = await claimDueLinks();
  await Promise.all(
    links.map((link) =>
      syncLink(link).catch((error: Error) =>
        logger.warn("Sync failed", { tokenId: link.id, error: error.message }),
      ),
    ),
  );
}
