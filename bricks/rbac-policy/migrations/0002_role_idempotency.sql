-- rbac-policy 0002 (story 3.2): a role created with an Idempotency-Key is stored once.
-- The key belongs to the workspace: the same key from another workspace is a different role. Roles made before this
-- migration have no key.
ALTER TABLE rbac_roles ADD COLUMN idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200);
CREATE UNIQUE INDEX IF NOT EXISTS rbac_roles_workspace_idempotency_idx ON rbac_roles(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
