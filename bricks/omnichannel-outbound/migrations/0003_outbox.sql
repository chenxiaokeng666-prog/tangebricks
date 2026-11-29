-- omnichannel-outbound 0003 (story 3.3): the outbox, the email provider that works with no configuration.
--
-- A message "sent" through the outbox is stored here and delivered to nobody. It is read back only through the
-- key- or operator-gated GET /message-outbox route (and in tests). Rows expire (expires_at: 7 days for msg_outbox, 24 hours for
-- msg_transactional_outbox) and are capped: older rows are deleted when a new one is stored.
--
-- msg_outbox holds a workspace channel's mail (workspace data). The app's own transactional mail (password reset,
-- sign-in links) belongs to no workspace and goes to msg_transactional_outbox: platform-wide personal data about one
-- user (user_id when known), holding live links, so it is kept only 24 hours (and at most 200 rows).

CREATE TABLE IF NOT EXISTS msg_outbox (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 200),
  channel_id TEXT CHECK (channel_id IS NULL OR length(channel_id) <= 64),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  sender TEXT CHECK (sender IS NULL OR length(sender) <= 255),
  recipient TEXT NOT NULL CHECK (length(recipient) BETWEEN 1 AND 255),
  subject TEXT CHECK (subject IS NULL OR length(subject) <= 255),
  body_text TEXT NOT NULL CHECK (length(body_text) <= 65536),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS msg_outbox_scope_idx ON msg_outbox(workspace_id, created_at);
CREATE INDEX IF NOT EXISTS msg_outbox_recipient_idx ON msg_outbox(workspace_id, recipient);

CREATE TABLE IF NOT EXISTS msg_transactional_outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT CHECK (user_id IS NULL OR length(user_id) <= 128),
  kind TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 64),
  recipient TEXT NOT NULL CHECK (length(recipient) BETWEEN 1 AND 255),
  subject TEXT CHECK (subject IS NULL OR length(subject) <= 255),
  body_text TEXT NOT NULL CHECK (length(body_text) <= 65536),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS msg_transactional_outbox_created_idx ON msg_transactional_outbox(created_at);
CREATE INDEX IF NOT EXISTS msg_transactional_outbox_recipient_idx ON msg_transactional_outbox(recipient);
CREATE INDEX IF NOT EXISTS msg_transactional_outbox_user_idx ON msg_transactional_outbox(user_id);
