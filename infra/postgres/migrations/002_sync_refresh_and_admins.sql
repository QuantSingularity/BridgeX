-- Adds redirect URIs, token refresh and data sync state, and named admins.
-- Run once, after 001.
BEGIN;

ALTER TABLE apps ADD COLUMN redirect_uris TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE link_sessions ADD COLUMN redirect_uri TEXT;
ALTER TABLE institution_tokens
    ADD COLUMN refresh_after TIMESTAMPTZ,
    ADD COLUMN next_sync_at TIMESTAMPTZ,
    ADD COLUMN sync_transaction_ids TEXT[],
    ADD COLUMN sync_balance_hash TEXT;
ALTER TABLE audit_log ADD COLUMN actor TEXT;

CREATE TABLE admin_users (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name       TEXT NOT NULL UNIQUE,
    key_hash   TEXT NOT NULL UNIQUE,
    is_active  BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMIT;
