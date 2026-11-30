# Eject: take your app with you

`projectx eject` writes an app as a self-contained folder. The folder builds and deploys with plain `npm` and `wrangler`
and needs nothing from this repository. The code is yours to edit. Story 6.6 writes the full guide, including moving a
deployed app's data.

```sh
pnpm projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--no-lockfile] [--date YYYY-MM-DD] [--allow-stub-identity]
```

The input is a blueprint JSON file, or the name of a preset in `presets/` (`reference-ai-saas` reads
`presets/reference-ai-saas.blueprint.json`). Relative paths (the blueprint and `--out`) are read from the folder you ran
the command in (pnpm passes it as `INIT_CWD`), not from the repository root. `--out` must be outside the repository.
Eject from a Studio export is not built yet.

## What it writes

1. The assembled app, as `assemble` writes it, with each generated file's "Do not edit" header replaced by
   `// Ejected from Tangebricks <catalog version> on <date>. This code is yours to edit.`
2. `vendor/<package>/`: every first-party `@tangebricks/*` package the app's code reaches, followed import by import (type-only
   imports included) from the generated sources. Only the files reached are copied, with the package's README,
   CHANGELOG, `LICENSE` and `NOTICE` (the repository's own `LICENSE` and `NOTICE` when the package has none). No tests or
   fixtures. Relative links in a copied README that point at files not copied become plain text. Each vendored
   `package.json` keeps only the `exports` whose files were copied, and points its `@tangebricks/*` dependencies at
   `file:../<package>`.
3. `package.json`: each vendored package as `file:./vendor/<package>`, and every third-party package at the exact version
   in this repository's `pnpm-lock.yaml`. Dev dependencies: `wrangler`, `typescript` and `@cloudflare/workers-types`,
   pinned. Scripts: `dev`, `build` (`wrangler deploy --dry-run --outdir dist`), `deploy` and `typecheck`. No licence is
   named for the app itself; that is the owner's choice. The README notes that the `@tangebricks/*` packages are installed from
   `vendor/` (`file:`), not from npm, so the `file:` dependencies must not become registry versions.
4. `package-lock.json`, from `npm install --package-lock-only --ignore-scripts` (it resolves and locks; it installs and
   runs nothing). Install with `npm ci`. `--no-lockfile` skips it; so does a machine without npm, with a warning.
5. `tsconfig.json` for `npm run typecheck`; `project.json`, kept as a record and marked `ejected`; `LICENSE` and
   `NOTICE` (Apache-2.0, for the vendored code); a `README.md` covering install, `wrangler dev`, deploy and `/readyz`; a
   `.gitignore`; and `.dev.vars.example`, with an empty placeholder for every secret the app's bricks declare and a
   commented line for every other setting the code reads (`PX_ALLOWED_ORIGINS`, `PX_APP_BASE_URL`, ...). No secret or
   `.env` value is copied.
6. `.tangebricks-eject.json`, the marker: who wrote the folder, and every file it wrote with its sha256.

The same blueprint gives the same files; only the date lines change with `--date`.

## Migrations and readiness

`wrangler.jsonc` names wrangler's migrations table (`"migrations_table": "d1_migrations"`). The generated `/readyz` reads
only the table a Tangebricks deploy fills (`_projectx_migrations`, with each migration's sha256). The ejected `/readyz`
reads whichever of the two tables exist, so a database migrated with `wrangler d1 migrations apply` reports ready, and a
database that a Tangebricks deploy migrated still has its sha256 compared. Tangebricks-deployed apps are unchanged: only
the ejected copy of the query differs.

The SQL migration files are copied byte for byte, header included, so they stay identical to what ran on a database that a
Tangebricks deploy migrated, and its recorded sha256 still matches. The "do not edit" in them stays true: a migration that
has run must not change. To change the schema, add a new migration file, and add its name to `MIGRATIONS` in
`src/index.ts`, or `/readyz` will not wait for it.

## Refusals

- An output folder inside the repository, the repository itself, or a folder above it.
- A non-empty output folder, unless `--force` is passed. Even then, `--force` replaces only an earlier eject:
  - it refuses a folder with a `.git` folder;
  - it refuses a missing or invalid marker (not JSON, no file list, or a listed path that is absolute, has `..` or a
    drive letter);
  - it refuses, and lists, any file the marker does not list or whose sha256 changed since (a `.dev.vars` counts: move it
    away first).
  Only then does it remove the files it wrote. `node_modules/`, `dist/` and `.wrangler/` (install output, build output and
  local state) are left as they are. Every path is checked before anything is removed or written.
- A blueprint that does not assemble (an unknown brick, a bad setting): the assembler's errors are printed.
- The `stub` identity, which trusts a request header: an ejected app has no access-key gate in front of it.
  `--allow-stub-identity` ejects it anyway, for a local experiment.
- A brick that cannot be ejected yet (below). The error names the brick and the import chain.
- The self-check. Before writing, and again on the written folder, eject fails if:
  - any `package.json` still has a `workspace:` dependency;
  - a `file:` dependency points outside the folder or outside `vendor/`;
  - a relative import climbs out of the folder;
  - a `@tangebricks/*` import does not resolve to a vendored package's exports;
  - a third-party import is undeclared or not pinned to one exact version;
  - a generated "Do not edit" header is left (migrations excepted);
  - a file names the repository's location or this machine's home folder. Every spelling counts, compared without case:
    as written, with forward slashes, JSON-escaped, URL-encoded, or as a `file://` URL.

## Bricks that cannot be ejected yet

These bricks import `@tangebricks/assembler` at run time, directly or through `@tangebricks/runtime`. The assembler's source imports
files of `packages/deploy` by relative path, so it cannot be vendored on its own:

| Brick | Why |
|---|---|
| `webhook-gateway` | imports `@tangebricks/assembler` (the catalog and webhook signature schemes) |
| `integration-connections` | imports `@tangebricks/assembler` (the catalog and integration manifests) |
| `identity-federation` | imports `@tangebricks/runtime`, which imports `@tangebricks/assembler` |

A blueprint with any of them, such as the `stripe-discord-ops` preset (webhook-gateway), is refused with the brick's name.
Moving what these bricks need out of the assembler into a package of its own is left for later.

## What an ejected app does not have

- The access-key gate a Tangebricks deploy puts in front of the Worker: every route is public behind the app's own
  identity guard.
- The graph Workflow runner. A blueprint's `workflows` are kept in `src/workflows.json` as a record only.
- Upgrades: the vendored packages no longer follow Tangebricks releases.

## The CI check

`pnpm eject:check` (the `eject` job in `.github/workflows/ci.yml`) ejects the reference preset to a new folder outside the
repository. It then:

1. writes its `package-lock.json` and installs with `npm ci`;
2. runs `npm run typecheck`, which must pass;
3. runs `npx wrangler deploy --dry-run --outdir dist`;
4. runs `npx wrangler d1 migrations apply --local`;
5. runs the built Worker on that local D1 with the folder's own Miniflare.

It fails if:

- any installed `@tangebricks/*` package, at any depth of `node_modules`, is not the folder's own `vendor/` copy;
- any installed package resolves into the repository;
- wrangler's build metafile shows a file read from outside the folder;
- `/readyz` does not answer 503 before the migrations and 200 after them.

Nothing is deployed.
