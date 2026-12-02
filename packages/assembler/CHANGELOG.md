# Changelog

`@tangebricks/assembler` stays at 0.0.0. Notable changes are listed here.

## Story 4.2 — built tarball

- The packed tarball carries `dist/` (JavaScript and `.d.ts`, built by `pnpm pack`'s `prepack`) and its `exports`
  point there (`publishConfig`); `src/` still ships alongside. In this repository the package keeps resolving its
  TypeScript sources.
- The tarball carries the README, this changelog, `LICENSE` and `NOTICE`; the package is Apache-2.0.
- The migration lint and the static-assets rules moved here from `@tangebricks/deploy` (`./migration-lint` and
  `./assets`), so the assembler no longer imports another package's sources by path. Behaviour is unchanged.
