-- Local development only. These credentials are public: do not load this file
-- into a shared or production database.
INSERT INTO apps (id, name, client_id, client_secret_hash, sandbox_mode) VALUES
    ('00000000-0000-0000-0000-000000000001',
     'BridgeX Sandbox App',
     'sandbox_client_id',
     encode(sha256('sandbox_client_secret'::bytea), 'hex'),
     true)
ON CONFLICT DO NOTHING;
