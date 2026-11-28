-- Story 2.14: connected projects. An existing app that runs bricks, added by an org member with token custody so Studio
-- can show its migration: the app's status endpoint (fetched server-side with the status key) and its route-handler
-- traffic from Analytics Engine (read with a token from the org's vault, deploy_tokens).
-- The status key is sealed with PX_VAULT_KEY (secrets-vault); only a hint is ever returned. Rows are keyed by org_id.

CREATE TABLE IF NOT EXISTS connected_projects (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  status_key_ciphertext TEXT NOT NULL,
  status_key_iv TEXT NOT NULL,
  status_key_hint TEXT NOT NULL,
  token_ref TEXT NOT NULL,
  dataset TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS connected_projects_org_idx ON connected_projects(org_id, created_at);

-- The earliest hour each route group was seen answering as `brick` or `shadow`. Analytics Engine keeps three months of
-- data, so the first flip is saved here; a saved date only ever moves earlier.
CREATE TABLE IF NOT EXISTS connected_project_groups (
  project_id TEXT NOT NULL,
  "group" TEXT NOT NULL,
  handler TEXT NOT NULL CHECK (handler IN ('brick', 'shadow')),
  first_seen_at TEXT NOT NULL,
  PRIMARY KEY (project_id, "group", handler)
);
