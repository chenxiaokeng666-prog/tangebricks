-- credit-wallet 0005 (story 6.9): each ledger row says whether a verified payment credited the workspace.
--
-- Other bricks need to know whether a workspace has ever paid (llm-gateway gives workspaces that never paid a smaller
-- share of its daily AI cap). "Paid" is an explicit marker on the row, set by the code that writes it, never guessed
-- from a key: the wallet's own verified-order top-up (confirmOrder) sets it, and so does a grant made with
-- `{ paid: true }` (subscription-plans' refill after a verified plan payment). Everything else (free-plan grants,
-- operator grants, refunds, imports, transfers, deductions) stays 0.
--
-- The column is added with DEFAULT 0, so every existing writer and reader keeps working. CHECK keeps it a flag.
ALTER TABLE credit_ledger ADD COLUMN paid INTEGER NOT NULL DEFAULT 0 CHECK (paid IN (0, 1));

-- The one prefix-based step: rows written before this migration are marked from the ledger keys that only a verified
-- payment ever wrote. GLOB is case-sensitive, so only these exact prefixes match.
--   * `order:<id>`: the wallet's verified-order top-up. Clients cannot use the prefix (400 IDEMPOTENCY_KEY_RESERVED),
--     and the row must be the order's own top-up (its metadata names the same order), as confirmOrder itself checks.
--   * `plan-credits:<plan>:order:<id>`: subscription-plans' refill after a verified plan payment. Clients cannot use
--     the prefix either; a free plan's period grant is `plan-credits:<plan>:<period>` and has no `:order:` part (a plan
--     id cannot contain ':').
UPDATE credit_ledger SET paid = 1
WHERE type = 'topup'
  AND (
    (idempotency_key GLOB 'order:?*'
      AND (CASE WHEN json_valid(metadata) THEN json_extract(metadata, '$.order_id') END) = substr(idempotency_key, 7))
    OR idempotency_key GLOB 'plan-credits:?*:order:?*'
  );

-- hasPaid reads one row per workspace through this index.
CREATE INDEX IF NOT EXISTS credit_ledger_paid_idx ON credit_ledger(workspace_id) WHERE paid = 1;

-- A payment that credits nothing (a paid plan with no plan credits, say) still makes the workspace one that has paid.
-- `walletCharger.markPaid` records it here, once per (workspace, key), without a ledger row: the ledger holds money
-- movements only. hasPaid reads this table and the ledger.
CREATE TABLE IF NOT EXISTS credit_paid_marks (
  workspace_id TEXT NOT NULL,
  mark_key TEXT NOT NULL CHECK (length(mark_key) BETWEEN 1 AND 200),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, mark_key)
);
