-- subscription-plans 0003 (story 3.7): paid plan changes wait for a verified payment.
-- One row per checkout a workspace starts for a priced plan. The plan, the amount (the plan's price in the currency's
-- minor unit when the checkout started, which is what the provider charges) and the currency are stored when the
-- provider order is created; the verified webhook is checked against this row, never against the request.
-- status moves once: 'pending' to 'applied' (the UPDATE that claims it writes apply_token, and the subscription change
-- in the same batch only happens if that token is the row's), or 'pending' to 'mismatch' (the provider's paid order
-- differs from this row; terminal, audited, nothing changes).
-- refilled is 1 once the plan's credits for the paid period are granted (or there are none to grant);
-- refill_retry_after is when the sweep may try a failed grant again.
-- user_id is nullable: a user's erasure anonymizes it and keeps the money record.
CREATE TABLE IF NOT EXISTS sub_plan_orders (
  order_id TEXT PRIMARY KEY CHECK (length(order_id) BETWEEN 1 AND 64),
  workspace_id TEXT NOT NULL,
  user_id TEXT,
  plan_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  provider_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'mismatch')),
  apply_token TEXT,
  refilled INTEGER NOT NULL DEFAULT 0 CHECK (refilled IN (0, 1)),
  refill_retry_after TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied_at TEXT
);

CREATE INDEX IF NOT EXISTS sub_plan_orders_workspace_idx ON sub_plan_orders(workspace_id, plan_id, status, created_at);
CREATE INDEX IF NOT EXISTS sub_plan_orders_refill_idx ON sub_plan_orders(status, refilled, refill_retry_after);
