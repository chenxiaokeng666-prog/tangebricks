# Quick start: a new app with `npm create @tangebricks`

You need Node.js 22.12 or later (what wrangler needs) and a Cloudflare account. Nothing from this repository is needed.

```sh
npm create @tangebricks@latest my-app
cd my-app
npm run dev
```

`npm create` writes the app into `my-app/`, installs its packages with `npm install`, and prints the next steps. The
folder must not exist yet, or must be empty. Its name becomes the Worker's name and the D1 database's name, lowercased,
with anything but letters, digits and dashes turned into dashes (the name it uses is shown when it differs).

## What you get

The default app is `reference-ai-saas`: an AI SaaS on credits, with sign-in, workspaces, an LLM gateway billed in
credits, plans, usage metering and API keys, plus a landing page. Pick another with `--preset` (after `--`, so npm
passes it on):

```sh
npm create @tangebricks@latest my-app -- --preset b2b-workspace-app
```

| Preset | What it is |
|---|---|
| `reference-ai-saas` (default) | AI SaaS on credits: sign-in, workspaces, LLM gateway billed in credits, plans, usage metering, API keys |
| `b2b-workspace-app` | B2B workspace app: sign-in, workspaces, roles, feature flags, in-app notifications, outbound webhooks |

With a terminal, `npm create` asks for the folder and the preset when you leave them out. With no terminal, or with
`--yes`, it uses the defaults (and a folder must be named). `--no-install` writes the files and skips `npm install`.
Like `--preset`, both go after `--`, or npm keeps them for itself:

```sh
npm create @tangebricks@latest my-app -- --preset b2b-workspace-app --yes --no-install
```

The app is an ordinary Cloudflare Workers project: `src/` (a Hono app), `migrations/` (D1), `public/` (the landing page),
`wrangler.jsonc`, and a `package.json` that depends on the published `@tangebricks/*` packages at exact versions. It is
what [`projectx eject`](eject.md) writes for the preset, with `npm run dev` and `npm run deploy` added; the app's own
`README.md` covers the rest (upgrades, settings, the GitHub Actions deploy workflow).

## Run it locally

```sh
npm run dev
```

This applies the migrations to a local D1 database, then starts `wrangler dev --local` on <http://localhost:8787>.
`http://localhost:8787/readyz` answers 200 once every migration has run.

`npm run dev` needs no Cloudflare login: it runs with remote bindings off. The one thing that needs `npx wrangler login`
in dev is Workers AI, which has no local version: in `reference-ai-saas` the LLM gateway's calls fail under
`npm run dev`. To try them, log in and run `npx wrangler dev` instead; the AI calls then run on your account and are
billed to it.

`.dev.vars` holds the local secrets. `npm create` gave each secret the app makes for itself (the session secret,
`BETTER_AUTH_SECRET`) a random value. `.gitignore` lists `.dev.vars`: never commit it. `.dev.vars.example` lists every
setting the app reads.

## Deploy it

```sh
npx wrangler login   # once
npm run deploy
```

`npm run deploy` deploys to the Cloudflare account wrangler is logged in to (or the one `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` name). If your login reaches several Cloudflare accounts, set `CLOUDFLARE_ACCOUNT_ID` to the
one to deploy to: wrangler cannot ask which one while `npm run deploy` runs. The first time it:

1. creates the D1 database named in `wrangler.jsonc` (or finds it, if the account already has one by that name) and
   writes its id into `wrangler.jsonc`;
2. applies the migrations to it (`wrangler d1 migrations apply DB --remote`);
3. gives each secret the app makes for itself a new random value on the Worker (never the one in `.dev.vars`);
4. runs `wrangler deploy` and prints the `workers.dev` address.

Run it again to deploy changes: it reuses the database, applies only new migrations and keeps the secrets. Commit
`wrangler.jsonc` after the first deploy, since it now names your database. Any other secret is yours to set with
`npx wrangler secret put <NAME>`; the printed next steps name the ones an app needs.

Real apps with sign-up belong on Workers Paid: password hashing takes more CPU per sign-up and sign-in than the free
plan's limit allows under load.

## The bricks in it

Each published brick has a reference page: what it does, its tier, routes, settings, secrets, and how it fared in
conformance and attack testing. Start at the [brick reference](bricks/README.md).

## Payments are in beta

The credit wallet and plans are in the app, and they work without a payment provider: purchases answer that payments
are not configured. Connecting a provider (the `PX_PAYMENT_*` settings in `.dev.vars.example`) is in beta; read the
credit-wallet and subscription-plans package READMEs before taking real money.

## How it is checked

`pnpm create:check` (CI's `create` job) publishes every package to a local registry, runs
`npm create @tangebricks@latest` for each preset outside the repository with no terminal, and checks that the app
installs from that registry, type-checks, builds, and answers `/readyz` under `npm run dev`. `scripts/create-live.ts`
runs the same app's `npm run deploy` (twice) on a test account and tears it down.
