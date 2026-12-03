import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./apps/studio-web/e2e",
  // e2e/ runs against the local servers global-setup starts; e2e-live/ (story 7.1) only against a deployed Studio named
  // by STUDIO_LIVE_URL (`STUDIO_LIVE_URL=<url> npx playwright test apps/studio-web/e2e-live`), and skips itself otherwise.
  projects: [{ name: "e2e" }, { name: "live", testDir: "./apps/studio-web/e2e-live" }],
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [["list"], ["json", { outputFile: "test-results/playwright-report.json" }]],
  globalSetup: "./apps/studio-web/e2e/global-setup.ts",
  use: {
    baseURL: "http://127.0.0.1:4173",
    // Requests made from test code (page.request) carry the session cookie but, unlike a browser,
    // no Origin header; cookie-authenticated mutating routes refuse those (CSRF check, story 0.14).
    // Send the app's own origin, exactly what the browser sends for the same request.
    extraHTTPHeaders: { origin: "http://127.0.0.1:4173" },
    viewport: { width: 1440, height: 900 },
    headless: true,
  },
});
