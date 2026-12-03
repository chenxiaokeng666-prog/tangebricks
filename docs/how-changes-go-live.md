# How changes go live

There are two ways an app is built, and each has its own path from a change to the deployed app:

- [An app made with `npm create` (or ejected)](#an-app-made-with-npm-create-or-ejected): its code is yours. You edit it,
  run it, and deploy it with wrangler.
- [An app built in Studio or over MCP](#an-app-built-in-studio-or-over-mcp): the blueprint is the source. An agent
  proposes changes, a person accepts them and approves deploys, and Studio deploys to preview, then production.

Both deploy into your own Cloudflare account. There is no hosted service.

## An app made with `npm create` (or ejected)

This is an ordinary Cloudflare Workers project: `src/` (a Hono app), `migrations/` (D1), `wrangler.jsonc`, and `public/` (the landing page) in `reference-ai-saas`.
See the [quick start](quick-start.md) to make one, and [eject.md](eject.md) for what eject writes.

### 1. Edit and run locally

Edit the code in `src/`, then:

```sh
npm run dev
```

It applies the migrations to a local D1 database, then starts `wrangler dev --local` on <http://localhost:8787>.
`npm run typecheck` type-checks the app, and `npm run build` bundles it into `dist/` without deploying.

### 2. Change the database with a new migration

Add a new file to `migrations/`, numbered after the last one. Never edit a migration that has already run.

- Add its file name to `MIGRATIONS` in `src/index.ts` too. `/readyz` answers 200 only once every migration listed there
  has run, so it then waits for the new one.
- Write migrations that only add: new tables, new nullable columns. Remove or rename in a later release, once no
  deployed code uses the old shape. The migrations are applied before the new code is deployed, so for a moment the
  old code runs on the new schema.

### 3. Deploy

```sh
npm run deploy
```

The first run creates the D1 database, applies the migrations, gives each secret the app makes for itself a random
value, and deploys. Every later run:

- reuses the database named in `wrangler.jsonc`;
- applies only the new migrations (`wrangler d1 migrations apply DB --remote`);
- keeps the secrets the Worker already has;
- runs `wrangler deploy`.

Commit `wrangler.jsonc` after the first deploy: it names your database. Set any other secret with
`npx wrangler secret put <NAME>`.

### Or deploy from GitHub Actions

The app ships `.github/workflows/deploy.yml`. It runs on every push to main, and from the Actions tab (on main only). It
installs with `npm ci --ignore-scripts`, type-checks, builds, stops if `wrangler.jsonc` has no database id yet, stops
if a database hand-over is still due, applies the migrations, then deploys.

Add two repository secrets first: `CLOUDFLARE_API_TOKEN` (a scoped API token that can edit Workers scripts and D1) and
`CLOUDFLARE_ACCOUNT_ID`. Run `npm run deploy` once by hand first, so the database exists and its id is committed. See
[eject.md](eject.md#the-deploy-workflow).

### Taking a newer Tangebricks release

The `@tangebricks/*` packages are pinned to exact versions. Raise them together in `package.json`, run `npm install`,
`npm run typecheck` and `npm run build`, and read each package's CHANGELOG for new migrations. The code in `src/` and
`migrations/` does not change by itself. See [eject.md](eject.md#upgrades).

### Going back

The app has no rollback script. The code is yours: revert it in git and run `npm run deploy` again. The database keeps
every migration that ran, so the code you go back to runs on the newer schema: another reason to write migrations that
only add.

## An app built in Studio or over MCP

Studio holds the app as a **blueprint**: its bricks, entities, settings and workflows. People edit it in Studio, and
agents edit it through Studio's MCP server ([MCP setup](mcp-setup.md)). Studio assembles the Worker from the blueprint
and deploys it through the Cloudflare REST API ([live-deploy.md](live-deploy.md)).

### 1. Every change is a revision

Each change to the blueprint makes a new revision. `revert_to_revision` reverts a project to an earlier revision by
applying the stored inverse operations.

### 2. Risky changes are proposals the owner accepts

An agent's change (`apply_ops`) is a **proposal** by default. It may apply a change directly only when the change is
safe for preview. These always need a proposal that an editor accepts in Studio, and a direct attempt answers
`PROPOSAL_REQUIRED`:

- a change to a money brick or a money setting;
- a destructive change (a removal, for example);
- a brick upgrade;
- any change to a project that has a live production deployment.

An API imported with `import_api` is always a proposal too. Nothing changes until a person accepts it.

### 3. Plan, approve, deploy to preview

- `deploy_plan` shows what would change: the diff, brick upgrades with their notes, migrations and settings. It changes
  nothing.
- `deploy_apply` deploys the plan. A deploy by an MCP token answers `APPROVAL_REQUIRED` and waits until a person
  approves it in Studio. The agent then retries with the approval.
- Secrets: a secret a brick generates is created by Studio on an approved preview deploy, and never shown. A required
  secret only a person has (an API key of another service) is added by the owner in Studio. An optional one never
  blocks.
- A major brick upgrade is refused (`UPGRADE_MAJOR_REQUIRES_ACK`) until it is acknowledged, and the owner approves it.

### 4. Promote to production

Production is reached by promoting what runs on preview. An MCP token's promotion also needs a Studio approval, bound
to the environment, the revision and the plan, including each migration's SQL. Production never generates secrets: it
needs the owner to add them, or takes them from preview when promoted.

### 5. Roll back

A rollback puts an earlier deployment of the same environment back. By default it rolls back the code only, and the
database keeps every migration and every row. A data restore (D1 Time Travel) is opt-in, states how much data it would
lose, and needs the owner's confirmation. Over MCP, `deploy_plan` with `rollbackTo` reviews a rollback and `deploy_apply`
with `rollbackTo` runs it, with the owner's approval. See [live-deploy.md](live-deploy.md#rollback-code-by-default-data-on-request).

### What a full run looks like

The [real-model benchmark](benchmark.md#what-one-run-does) drives this whole path with a real agent: the owner issues
an MCP token with the `read`, `edit` and `deploy` scopes, the agent builds and deploys to preview, and a scripted owner
reviews proposals and approves preview deploys in Studio.

Sources: [live-deploy.md](live-deploy.md), [eject.md](eject.md), [benchmark.md](benchmark.md#what-one-run-does), the
MCP tool descriptions in `packages/mcp-server/src/tools.ts`, and the template README that `npm create` writes into each
app.
