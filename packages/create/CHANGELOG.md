# Changelog

`@tangebricks/create` stays at 0.0.0 until the first release. Notable changes are listed here.

## Story 4.4 — npm create @tangebricks

- `npm create @tangebricks@latest <dir>` writes a new app from a preset (default `reference-ai-saas`, the AI-credits
  SaaS; also `b2b-workspace-app`), names its Worker and D1 database after the folder, generates `.dev.vars`, runs
  `npm install` and prints the next steps. Flags: `--preset <name>`, `--yes`, `--no-install`, `--help`.
- The templates are `projectx eject`'s registry-mode output, baked at build time: the app depends on the published
  `@tangebricks/*` packages. `npm run dev` applies the local migrations first; `npm run deploy` creates the database
  once, applies the migrations remotely, sets the generated secrets and deploys, and is safe to run again.
