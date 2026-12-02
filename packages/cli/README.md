# @tangebricks/cli

The `projectx` command line.

```sh
npm install @tangebricks/cli
npx projectx --help
```

`projectx eject <blueprint-file-or-preset> --out <dir>` writes a stand-alone Worker project from a blueprint. Ejecting
currently runs from a checkout of the Tangebricks repository (`pnpm projectx eject ...`): it vendors brick sources from
the checkout. Ejecting from the installed package alone is not supported yet.

The published package's `bin` and exports point at built JavaScript in `dist/`; `src/` ships beside it (the eject's
database hand-over script is generated from `src/adopt-database.ts`). Apache-2.0: see `LICENSE` and `NOTICE`.
