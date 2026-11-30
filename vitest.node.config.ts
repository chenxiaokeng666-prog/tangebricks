import { defineConfig } from "vitest/config";
import { SERIAL_NODE_TESTS } from "./vitest.node-serial.config.ts";

// Tests that need Node itself: the file system, child processes, process-wide traps. Anything that must prove a claim
// about Workers runs in vitest.workers.config.ts instead. Files are named *.node.test.ts. The few that seed the real
// tree or run whole-repo gates run one at a time in vitest.node-serial.config.ts, after everything else.
export default defineConfig({
  test: {
    name: "node",
    environment: "node",
    setupFiles: ["./apps/studio-api/test/miniflare-dispose-guard.ts", "./test/support/assertion-counter.ts"],
    include: [
      "packages/*/test/**/*.node.test.ts",
      "bricks/*/test/**/*.node.test.ts",
      "apps/*/test/**/*.node.test.ts",
      "test/**/*.node.test.ts",
      "scripts/test/**/*.node.test.ts",
    ],
    exclude: ["**/node_modules/**", ...SERIAL_NODE_TESTS],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
