-- Upgrades a database created by BridgeX 0.1.0 before secrets were protected.
-- Run once. Client secrets keep working. Webhooks must be registered again and
-- institutions linked again, because the stored formats have changed.
BEGIN;

ALTER TABLE apps ADD COLUMN client_secret_hash TEXT;
UPDATE apps
   SET client_secret_hash = encode(sha256(convert_to(client_secret, 'UTF8')), 'hex');
ALTER TABLE apps ALTER COLUMN client_secret_hash SET NOT NULL;
ALTER TABLE apps DROP COLUMN client_secret;

UPDATE apps SET webhook_url = NULL, webhook_secret = NULL;
UPDATE institution_tokens SET status = 'revoked' WHERE status = 'active';

COMMIT;
