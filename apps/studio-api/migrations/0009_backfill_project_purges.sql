-- Org deletes made before 0008 removed only the projects rows, so state of deleted projects is still kept under their
-- slugs. Every slug that has such leftover rows and no projects row gets a purge marker, once: the slug can then be
-- claimed only through project create, which purges the leftover state first (apps/studio-api/src/project-purge.ts).
-- Only tables that the earlier migrations create are read here; Studio also runs a backfill over its lazily created
-- per-project tables when it starts (ensureStudioD1Schema).

CREATE INDEX IF NOT EXISTS studio_audit_log_project_idx ON studio_audit_log(project_id, org_id);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM studio_audit_log
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM studio_secret_vault
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM project_environments
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM project_deployments
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM studio_builds
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM builds
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM deployments
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM deployment_steps
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM studio_approval_requests
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM project_retention_settings
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);

INSERT OR IGNORE INTO studio_project_purges (project_id, org_id, requested_at)
SELECT DISTINCT project_id, 'unknown', datetime('now') FROM data_browser_audit_log
WHERE project_id IS NOT NULL AND project_id NOT IN (SELECT project_id FROM projects);
