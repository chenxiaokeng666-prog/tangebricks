# Changelog

`@tangebricks/runtime` stays at 0.0.0. Notable changes are listed here.

## Story 4.2 — built tarball

- The packed tarball carries `dist/` (JavaScript and `.d.ts`, built by `pnpm pack`'s `prepack`) and its `exports`
  point there (`publishConfig`); `src/` still ships alongside. In this repository the package keeps resolving its
  TypeScript sources.
- The tarball carries the README, this changelog, `LICENSE` and `NOTICE`; the package is Apache-2.0.
- `zod` is a runtime dependency (`src/rehearse.ts` imports it); it was a dev dependency.
