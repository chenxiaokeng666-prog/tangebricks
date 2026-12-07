-- A project's state is keyed by its slug, which is global: its Blueprint DO, its sandbox DOs and its per-project rows.
-- When a project is deleted (with its org) a row is written here in the same batch that removes the project, and it is
-- removed once the project's state has been purged. While it is here the slug can only be claimed through project
-- create, which purges first. See apps/studio-api/src/project-purge.ts.

CREATE TABLE IF NOT EXISTS studio_project_purges (
  project_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
