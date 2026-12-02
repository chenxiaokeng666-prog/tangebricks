# @tangebricks/cli

The `projectx` command line.

```sh
npm install @tangebricks/cli
npx projectx --help
```

`projectx eject <blueprint-file-or-preset> --out <dir>` writes a stand-alone Worker project from a blueprint. By default
the project depends on the published `@tangebricks/*` packages its code imports, at exact versions; `--vendor` copies
their sources into `vendor/` instead (see docs/eject.md). Ejecting currently runs from a checkout of the Tangebricks
repository (`pnpm projectx eject ...`): it assembles the blueprint and reads the packages there. Ejecting from the
installed package alone is not supported yet.

The published package's `bin` and exports point at built JavaScript in `dist/`; `src/` ships beside it (the eject's
database hand-over script is generated from `src/adopt-database.ts`). Apache-2.0: see `LICENSE` and `NOTICE`.
