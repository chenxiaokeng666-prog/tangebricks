# @tangebricks/create

Starts a new Tangebricks app: a Cloudflare Workers project you own, depending on the published `@tangebricks/*`
packages.

```sh
npm create @tangebricks@latest my-app
cd my-app
npm run dev        # local, no login: migrations on a local D1, then wrangler dev --local
npx wrangler login # once
npm run deploy     # creates the D1 database, migrates, sets the generated secrets, deploys
```

Options (after `--` when run through `npm create`):

- `--preset <name>`: the app to start from. `reference-ai-saas` (the default: an AI SaaS on credits) or
  `b2b-workspace-app`.
- `--yes`: ask nothing, use the defaults. With no terminal the defaults are used too.
- `--no-install`: write the files only; run `npm install` yourself.
- `--help`: the usage.

The folder must not exist or must be empty. Its name becomes the Worker's and the database's name (lowercased, with
anything but letters, digits and dashes turned into dashes).

Each template is the output of `projectx eject <preset>` from the Tangebricks repository, baked into this package when
it is built, with `npm run dev` and `npm run deploy` wired in. The package has no dependencies. Apache-2.0: see
`LICENSE` and `NOTICE`.
