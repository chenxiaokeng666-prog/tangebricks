# The API-key audit CLI

`pnpm app:audit` lists what one API key did in an app built from bricks: its MCP tool calls (tool, HTTP status, time)
and any other audit event it caused. It works for any app with **public-api-keys** and **audit-trail** (1.3.0 or later),
through the app's own public route, and needs only a read-only key.

```sh
APP_API_KEY=sk_live_… pnpm app:audit https://my-app.example.workers.dev
APP_API_KEY=sk_live_… pnpm app:audit https://my-app.example.workers.dev --json
```

```text
https://my-app.example.workers.dev: actor apikey:key_3f… in workspace ws_…
3 MCP tool call(s), 0 other event(s)

TIME                      TOOL                            STATUS                ROUTE
2026-11-29T03:10:01.120Z  list_usage_ledgers              200                   GET /api/usage_ledgers
2026-11-29T03:10:01.480Z  get_usage_ledgers               200                   GET /api/usage_ledgers/{id}
2026-11-29T03:10:02.015Z  create_usage_ledgers            403 (over-scope)      POST /api/usage_ledgers
```

| Option | Meaning |
|---|---|
| `--json` | The result as JSON: `actor`, `workspaceId`, `calls` (`time`, `tool`, `method`, `path`, `status`, `result`, `reason`), `otherEvents`, `rowsRead`, `truncated`. |
| `--max <n>` | The most audit rows read (default 1000, 100 per request). |
| `--prefix <path>` | Where audit-trail is mounted (default `/api`). |

Exit codes: 0 listed, 1 refused or failed (with one line on stderr saying why), 2 usage.

## How it reads

It sends `GET <prefix>/audit/events?actor=self&limit=100&offset=…` with `Authorization: Bearer <key>`, page by page.
`actor=self` means the caller's own actor, which for a key is `apikey:<keyId>`; audit-trail answers it from the verified
workspace context alone, so a read-only key can read its own rows. Reading every actor's events, or another actor's
(`actorId=`), needs audit-trail's `audit_events.read` permission (every member by default, as before 1.3.0), and the CLI
never asks for it.

The app's MCP server writes two rows for each tool call (an `attempt` before it is sent, an `outcome` with the HTTP
status after), or one `refused` row for a call it never sent ([MCP on your app](mcp-on-your-app.md)). The CLI pairs
them into one line per call: the status, `refused (<reason>)`, or `no outcome` for an attempt with no outcome row. Only
rows the app wrote itself count (`via_capability`; `mcp.*` is reserved, so nobody can post one).

## Rules

- **The key comes from `APP_API_KEY` only.** An argument that looks like a key (`sk_…`) is refused with exit 2, so a key
  never lands in shell history or a process list. The key is never printed: not in the output, not in an error.
- **https only**, except a loopback address (`localhost`, `127.0.0.0/8`, `[::1]`) for an app running locally. A URL with
  credentials in it is refused. Nothing is sent before the URL is accepted.
- **An invalid, expired or revoked key** is exit 1: `the app refused the key: it is invalid, expired or revoked (401
  INVALID_API_KEY)`. An app without audit-trail is exit 1 too (`404`, "is audit-trail enabled?").
- **A ProjectX preview with the stub identity** keeps every path behind its access key: put it in `APP_ACCESS_KEY` and
  the CLI sends it in the access-key header (never printed either).

## Where it lives

- `scripts/app-audit.ts`: the command (`main`), the read (`auditApiKey`) and the pairing (`callsFromRows`).
- `bricks/audit-trail/src/routes.ts`: `actor=self` and the `audit_events.read` permission.
- Benchmark line 11 runs it with line 12's keys (`scripts/lib/app-audit-check.ts`; see [the benchmark](benchmark.md)),
  and so does the live reference app proof (step 4a of `--blueprint reference-ai-saas` in [live deploy](live-deploy.md)).
- Tests: `scripts/test/app-audit.node.test.ts` (against audit-trail's real routes and recorder),
  `bricks/audit-trail/test/audit.test.ts` and the assembled app's attack suite
  (`packages/assembler/test/app-mcp.attack.test.ts`, a read-only key reading its own rows).
