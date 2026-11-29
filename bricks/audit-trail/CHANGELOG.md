# Changelog

## 1.2.0 — the app's MCP server audits through this brick (story 3.8)

### Changed (public route behaviour)

- `POST /audit/events` also refuses `mcp.*` actions with 400 `RESERVED_ACTION` (as it already did `platform.*` and
  `audit.*`). Only the app writes them, through `auditRecorder` (`via_capability = 1`): its MCP server records every
  tool call as `mcp.tool_call`, so a workspace member cannot plant or fake one. A client that posted its own `mcp.*`
  actions must use another namespace. Minor, not major: the route's request and answer shapes do not change; one more
  namespace joins the reserved list.

### Added

- `GET /audit/events` rows carry `via_capability` (boolean): true for a row the app wrote through `auditRecorder`.
  Additive.

## 1.1.0 — permissions (story 3.4: rbac-policy on every mutating route)

- `POST /audit/events` checks `audit-trail/audit_events.record` (every member by default, as before) with the sdk's
  `requirePermission`. Manifest `permissions`. No behaviour change.

## Unreleased (story 2.6: declared audit capability)

- `auditRecorder`, declared in `worker.capabilityExports` for `audit-logging`, so other bricks write audit rows through
  the assembler's `$capability` option instead of this brick's table: `statement()` (an sdk audit statement to run in
  the caller's own D1 batch, optionally only after a change), `record()` (optionally deduplicated by key), `outcome()`
  (an appended `audit.outcome` row; the log stays append-only), `latestOutcome()`, `pendingWithoutOutcome()` and
  `pendingAcrossWorkspaces()`. Actor types `user` and `system` only.
- Migration 0002: `via_capability` (the capability marker; the recorder reads only marked rows) and `dedupe_key`
  (unique per workspace when set). Additive: existing rows get 0 and NULL.
- `POST /audit/events` refuses the reserved `platform.*` and `audit.*` actions with 400 `RESERVED_ACTION`.

## 1.0.0 — initial versioned release
