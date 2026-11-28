-- public-api-keys 0003 (story 3.2): a key created with an Idempotency-Key is created once.
-- idempotency_key: the key the creating request sent; unique within the workspace (another workspace's same key is a
-- different request). idempotency_request: a SHA-256 of the request's name, scopes, role and expiry, so a retry with
-- different content is told apart from a true retry. Keys made before this migration, or without the header, have neither.
ALTER TABLE key_api_keys ADD COLUMN idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200);
ALTER TABLE key_api_keys ADD COLUMN idempotency_request TEXT CHECK (idempotency_request IS NULL OR length(idempotency_request) = 64);
CREATE UNIQUE INDEX IF NOT EXISTS key_api_keys_idempotency_idx ON key_api_keys(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
