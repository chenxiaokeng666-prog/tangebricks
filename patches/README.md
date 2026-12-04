# Dependency patches

Applied by pnpm on install (`patchedDependencies` in `pnpm-workspace.yaml`). Each one is a local fix, and each should be
removed as soon as the upstream package fixes the problem.

## `@cloudflare/vitest-plugin@1.9.0`: oversized warm-module snapshot

**Symptom.** In a full workerd run, such as `pnpm catalog:tiers` in CI, the test worker crashes with
`WebSocket protocol error; protocolError.statusCode = 1009; protocolError.description = Message is too large`. Vitest then
reports `Worker exited unexpectedly ... while running test file` for whichever file was running. On GitHub's runner that
was `bricks/queue-jobs/test/jobs.test.ts`.

**Cause.** When a worker starts a test file, Vitest sends one `fetchWarmModules` reply. It holds every module the server
has already transformed in the import graphs of that worker's test files, and the pool sends it to workerd as a single
WebSocket message. Test files that import `out/max-compatible` (every brick) pull in nearly the whole repository. Late in
a full run, that reply reached about 33.5 MB, at workerd's 32 MiB message limit. The extra bytes from a longer checkout
path, or from any small source change, then tipped it over.

**Patch.** A `fetchWarmModules` reply over 24 MiB is replaced with `null`. Vitest treats a missing snapshot as none and
fetches those modules one at a time. Only that reply changes; every other message is sent unchanged. Set
`NODE_DEBUG=vitest-plugin` to see when the patch replaces a reply.

**Status.** Version 1.10.3 (2026-12-03) still sends the reply without a size check. To update the plugin, re-create the
patch with `pnpm patch @cloudflare/vitest-plugin@<version>`, or drop it once upstream limits the reply.
