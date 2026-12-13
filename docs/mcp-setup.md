# MCP setup: Claude Code and Cursor

An AI agent can reach Tangebricks through two different MCP servers. Pick the one for the job:

| Server | What the agent does with it | Credential | Address |
|---|---|---|---|
| **Your app's own `/mcp`** | Uses a built app: its entities and routes, as a program with an API key would | an app API key, `sk_live_...` | `http://localhost:8787/mcp` locally, or your deployed address plus `/mcp` |
| **Studio's `/mcp`** | Builds an app: edits the blueprint, plans and deploys | a Studio MCP token, `px_mcp_...` | your Studio's address plus `/mcp` |

Both speak MCP over Streamable HTTP, POST only: a GET or DELETE answers 405, and clients carry on over POST. Both take
the credential as an `Authorization: Bearer ...` header. Never commit a real key or token: the examples below read it
from an environment variable.

## Your app's `/mcp`

An app made with `npm create` has it from day one, because both templates include `public-api-keys` and
`audit-trail` (see the quick start's [Agents can use it from day one](quick-start.md#agents-can-use-it-from-day-one)).

1. Sign in to the app as a workspace owner or admin, and mint a key with `POST /api/api-keys`:
   `{"name": "my agent", "scopes": ["*"]}`, or `["read"]` for a read-only key. The answer holds the key once.
2. Put the key in an environment variable, for example `APP_API_KEY`, where your MCP client starts.
3. Point the client at the app's `/mcp`, with the configs below.

The key's workspace and scopes apply to every tool call, and each call is written to the app's audit log. Read the rules,
the tools and the rate limit in [MCP on your app](mcp-on-your-app.md).

## Studio's `/mcp`

Studio's MCP server builds apps. Its tools read the catalog and the blueprint, change the blueprint (as proposals the
owner accepts), and plan and deploy (with the owner's approval): see [How changes go live](how-changes-go-live.md#an-app-built-in-studio-or-over-mcp).

There is no hosted Studio. Studio (`apps/studio-api` and `apps/studio-web` in this repository) is meant to run on your own
Cloudflare account, but a guide to running your own is not written yet. Today this repository runs it in-process for its
live checks ([live-deploy.md](live-deploy.md), [benchmark.md](benchmark.md#what-one-run-does)).

**The token.** A Studio MCP token is bound to one project, and carries scopes:

| Scope | Allows |
|---|---|
| `read` | reading the catalog, the blueprint, runs and logs, and reviewing plans |
| `edit` | changing the blueprint (proposals, and preview-safe direct edits) |
| `deploy` | `deploy_apply`, which still waits for the owner's approval |
| `connect` | `request_connection`: asking the owner, through a consent link, for a secret |

Only a signed-in organization owner or admin can issue one. In Studio, open the project's Agents page and choose
**Connect an agent**: name the agent, choose its scopes, and copy the token, a ready `claude mcp add` command or a JSON
config. The token is shown once. Without the page, call `POST /api/orgs/<org id>/mcp-tokens` with your signed-in session
and a body such as `{"projectId": "<project>", "scopes": ["read", "edit", "deploy"], "clientName": "claude-code"}`.
Without `scopes`, the token gets `read` and `edit`, or only `read` for a viewer. The answer holds the token (`px_mcp_...`)
once. An MCP token cannot issue another token. Revoke a token with `DELETE /api/orgs/<org id>/mcp-tokens/<token id>`.

**The project.** The agent does not have to name its project. When it connects, the server's `instructions` name the
project the token is bound to, every tool's `project` argument is optional and defaults to that project, and a call
naming any other project is refused with a message that names the token's own project.

## Claude Code

Add the server with `claude mcp add`. The header is stored as you type it, so this form keeps the key in your own
`~/.claude.json` (the default `local` scope), not in the project:

```sh
claude mcp add --transport http my-app http://localhost:8787/mcp --header "Authorization: Bearer sk_live_..."
```

To share the server with everyone working in the project, use a project `.mcp.json` file in its root instead.
Claude Code expands `${VAR}` in `url` and `headers`, so the file names the variable and holds no key:

```json
{
  "mcpServers": {
    "my-app": {
      "type": "http",
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer ${APP_API_KEY}" }
    }
  }
}
```

For Studio, the same shape with Studio's address and `Bearer ${STUDIO_MCP_TOKEN}`. Run `claude mcp list` to check that
the server connects. `claude mcp add --scope project ...` writes `.mcp.json` too, but with the header exactly as
typed, so use the file form above for anything you commit.

## Cursor

Cursor reads `.cursor/mcp.json` in a project, and `~/.cursor/mcp.json` for every project. A remote server has a `url`
and `headers`, and Cursor resolves `${env:NAME}` in them:

```json
{
  "mcpServers": {
    "my-app": {
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer ${env:APP_API_KEY}" }
    }
  }
}
```

For Studio, use Studio's address and `Bearer ${env:STUDIO_MCP_TOKEN}`.

## If it does not connect

- **401:** no `Authorization` header reached the server, or the key or token is wrong, revoked or expired. A Studio token
  not bound to a project is no longer accepted: issue a project token.
- **`/mcp` is not there:** the app lacks `public-api-keys` or `audit-trail`. See
  [Troubleshooting](troubleshooting.md#mcp-is-not-mounted).
- **The agent's change or deploy is refused:** `PROPOSAL_REQUIRED` and `APPROVAL_REQUIRED` wait for the owner in Studio.
  See [Troubleshooting](troubleshooting.md#studios-mcp-server-answers-proposal_required-or-approval_required).

Sources (checked 2026-12-03): Claude Code's MCP page, <https://code.claude.com/docs/en/mcp> (`claude mcp add
--transport http`, `--header`, `--scope`, `.mcp.json` with `type`, `url` and `headers`, `${VAR}` expansion); Cursor's
MCP page, <https://docs.cursor.com/context/model-context-protocol> (`.cursor/mcp.json` and `~/.cursor/mcp.json`, `url`
and `headers`, `${env:NAME}`); Studio's token route and scopes in `apps/studio-api/src/auth.ts`; the bench's MCP config
in `scripts/agent-bench.ts`.
