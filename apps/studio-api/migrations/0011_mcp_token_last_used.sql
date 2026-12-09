-- Story 11.12: when each MCP token was last used, for the Agents page's "last seen". studio-api writes it when a token
-- resolves: the first use always, then at most once a minute per token (apps/studio-api/src/auth.ts recordMcpTokenUse).
-- Studio's runtime schema step adds the same column to databases it created itself (ensureStudioD1Schema).
--
-- SQLite has no ADD COLUMN IF NOT EXISTS: apply this before the Worker that writes the column is deployed.

ALTER TABLE studio_mcp_tokens ADD COLUMN last_used_at TEXT;
