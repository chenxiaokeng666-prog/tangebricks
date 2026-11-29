-- llm-gateway 0003 (story 3.5): hard daily caps on model calls, and request idempotency keys.
--
-- ai_daily_call_counters: one row per scope and UTC day. scope is 'global' (the whole app) or 'ws:<workspace id>'.
-- A call takes a slot with one conditional upsert (calls = calls + 1 WHERE calls < cap) before the model is called, so
-- parallel calls can never push a counter past its cap. A global table: it holds counts only, never a prompt or output.
CREATE TABLE IF NOT EXISTS ai_daily_call_counters (
  scope TEXT NOT NULL CHECK (length(scope) BETWEEN 1 AND 200),
  day TEXT NOT NULL CHECK (length(day) = 10),
  calls INTEGER NOT NULL DEFAULT 0 CHECK (calls >= 0),
  PRIMARY KEY (scope, day)
);

-- ai_request_keys: a client's Idempotency-Key, claimed once per workspace (status 'pending') before anything is charged
-- or generated, and marked 'done' when the call delivered text. A repeated key gets 409 (with the first call's log id)
-- and never reaches the model or the wallet. A call that ends without delivering text releases its key, so it can be
-- retried. A 'done' key expires after 24 hours, and a 'pending' one left by a crashed call after 10 minutes.
CREATE TABLE IF NOT EXISTS ai_request_keys (
  workspace_id TEXT NOT NULL,
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
  log_id TEXT NOT NULL CHECK (length(log_id) <= 64),
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, request_key)
);
