# Eject: take your app with you

`projectx eject` writes an app as a self-contained folder. The folder builds and deploys with plain `npm` and `wrangler`
and needs nothing from this repository. The code is yours to edit. Story 6.6 writes the full guide, including moving a
deployed app's data.

```sh
pnpm projectx eject <blueprint-file-or-preset> --out <dir> [--force] [--date YYYY-MM-DD] [--allow-stub-identity]
```

The input is a blueprint JSON file, or the name of a preset in `presets/` (`reference-ai-saas` reads
`presets/reference-ai-saas.blueprint.json`). Eject from a Studio export is not built yet.

## What it writes

1. The assembled app, as `assemble` writes it, with each generated file's "Do not edit" header replaced by
   `// Ejected from Tangebricks <catalog version> on <date>. This code is yours to edit.` SQL migrations are kept byte for
   byte, header included: the app's readiness check compares each one's sha256 with the one the database recorded.
2. `vendor/<package>/`: every first-party `@poc/*` package the app's code reaches, followed import by import (type-only
   imports included) from the generated sources. Only the files reached are copied, with the package's README,
   CHANGELOG, `LICENSE` and `NOTICE` (the repository's own `LICENSE` and `NOTICE` when the package has none). No tests or
   fixtures. Each vendored `package.json` keeps only the `exports` whose files were copied, and points its `@poc/*`
   dependencies at `file:../<package>`.
3. `package.json`: each vendored package as `file:./vendor/<package>`, every third-party package at the exact version
   in this repository's `pnpm-lock.yaml`, and `wrangler` as a dev dependency. Scripts: `dev`, `build`
   (`wrangler deploy --dry-run --outdir dist`) and `deploy`.
4. `project.json`, kept as a record and marked `ejected`; `LICENSE` and `NOTICE` (Apache-2.0); a `README.md` covering
   install, `wrangler dev` and deploy; a `.gitignore`; and `.dev.vars.example` with an empty placeholder for every secret
   the app's bricks declare. No secret or `.env` value is copied.
5. `.tangebricks-eject.json`, the marker that `--force` looks for.

The same blueprint gives the same files; only the date lines change with `--date`.

## Refusals

- An output folder that is not empty, unless `--force` is passed **and** the folder holds the marker of an earlier
  eject. The repository itself, and any folder above it, is always refused.
- A blueprint that does not assemble (an unknown brick, a bad setting): the assembler's errors are printed.
- The `stub` identity, which trusts a request header: an ejected app has no access-key gate in front of it.
  `--allow-stub-identity` ejects it anyway, for a local experiment.
- The self-check. Before writing, and again on the written folder, eject fails if any `package.json` still has a
  `workspace:` dependency, a `file:` dependency points outside the folder or outside `vendor/`, a relative import climbs
  out of the folder, a `@poc/*` import does not resolve to a vendored package's exports, a third-party import is
  undeclared or not pinned to one exact version, a generated "Do not edit" header is left, or a file names the
  repository's location.

## What an ejected app does not have

- The access-key gate a Tangebricks deploy puts in front of the Worker: every route is public behind the app's own
  identity guard.
- The graph Workflow runner. A blueprint's `workflows` are kept in `src/workflows.json` as a record only.
- Upgrades: the vendored packages no longer follow Tangebricks releases.

## The CI check

`pnpm eject:check` (the `eject` job in `.github/workflows/ci.yml`) ejects the reference preset to a new folder outside
the repository, runs `npm install` there, then `npx wrangler deploy --dry-run --outdir dist`. It fails if any installed
`@poc/*` package is not the folder's own `vendor/` copy, if any installed package resolves into the repository, or if
wrangler's build metafile shows a file read from outside the folder. Nothing is deployed.
