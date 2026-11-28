-- in-app-notifications 0002 (story 3.2): a notification sent with an Idempotency-Key is stored once.
-- The key belongs to the sending workspace: the same key from another workspace is a different notification.
-- Rows made before this migration have no key. Platform-wide rows (workspace_id NULL) are never sent with a key.
ALTER TABLE notif_notifications ADD COLUMN idempotency_key TEXT CHECK (idempotency_key IS NULL OR length(idempotency_key) BETWEEN 1 AND 200);
CREATE UNIQUE INDEX IF NOT EXISTS notif_workspace_idempotency_idx ON notif_notifications(workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
