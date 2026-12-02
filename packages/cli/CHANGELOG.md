# Changelog

`@tangebricks/cli` stays at 0.0.0. Notable changes are listed here.

## Story 4.2 — built tarball

- The packed tarball carries `dist/` (JavaScript and `.d.ts`, built by `pnpm pack`'s `prepack`) and its `exports`
  point there (`publishConfig`); `src/` still ships alongside. In this repository the package keeps resolving its
  TypeScript sources.
- The tarball carries the README, this changelog, `LICENSE` and `NOTICE`; the package is Apache-2.0.
- `projectx --help` (also `-h` and `help`) prints the usage and exits 0. The installed `bin` runs through a
  `node_modules/.bin` link.
