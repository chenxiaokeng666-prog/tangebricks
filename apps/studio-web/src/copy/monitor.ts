// Story 11.6 (AD-10; EXPERIENCE.md Voice and Tone, Monitor): the plain words of the Monitor page, its health cards, its
// window switch and its tabs. Sentence case; plain words first and the technical term second; every empty state says
// what to do next.

export const MONITOR_COPY = {
  title: "Monitor",
  description: "How your app is doing where it runs: its health, its workflow runs and its logs.",
  loading: "Loading the environment's health",
  windowLabel: "Time window",
  windows: { "24h": "Last 24 hours", "7d": "Last 7 days" },
  cardsLabel: (env: string, window: string) => `${env} health, ${window.toLowerCase()}`,
  tabsLabel: "Monitor views",
  tabs: { runs: "Runs", logs: "Logs", failing: "Failing" },
  cards: {
    requests: {
      title: "Requests",
      detail: (perMinute: string) => `${perMinute} a minute on average`,
      rare: "Under 0.1 a minute on average",
      none: "No requests in this window",
    },
    errors: {
      title: "Server errors",
      term: "5xx",
      detail: (percent: string) => `${percent}% of requests`,
      rare: "Under 0.1% of requests",
      none: "No requests in this window",
      ok: "None",
      some: "Some",
      failing: "Failing",
    },
    latency: {
      title: "Response time",
      term: "p95",
      unit: "ms",
      /** The value when there were no requests to time: a dash, not "0 ms". */
      empty: "–",
      detail: (p50: string, p99: string) => `p50 ${p50} ms · p99 ${p99} ms`,
      none: "No requests in this window",
    },
    failures: {
      title: "Workflow failures",
      detail: (total: string) => `of ${total} ${total === "1" ? "run" : "runs"}`,
      none: "No workflow runs in this window",
      ok: "None",
      some: "Some",
      failing: "Failing",
    },
    queues: {
      title: "Queues",
      unit: "waiting",
      detail: (queues: number, failed: string) =>
        `${queues === 1 ? "1 queue" : `${queues} queues`} · ${failed} ${failed === "1" ? "failed message" : "failed messages"}`,
      none: "No queue has reported yet",
      failed: "Failed messages",
    },
    database: {
      title: "Database",
      term: "D1",
      unit: (n: number) => (n === 1 ? "query" : "queries"),
      detail: (p95: string, errors: string) => `p95 ${p95} ms · ${errors} ${errors === "1" ? "error" : "errors"}`,
      none: "No queries in this window",
      errors: "Errors",
    },
  },
  partialTitle: "Cloudflare's analytics aren't in these numbers.",
  partialBody: "They come from what your app recorded itself, so requests Cloudflare answered before your app ran aren't counted. The cards show the rest.",
  notDeployedTitle: (env: string) => `Nothing runs in ${env} yet.`,
  notDeployedBody: (env: string) =>
    `Monitor shows how a deployed environment is doing: its requests, errors, speed, workflow failures, queues and database. Deploy to ${env} to start seeing them.`,
  deploy: (env: string) => `Deploy to ${env}`,
  sandboxTitle: "Monitor covers Preview and Production.",
  sandboxBody: "The sandbox is a short free trial on Studio's account and keeps no health data. Show Preview to see how it's doing.",
  showPreview: "Show Preview",
  /** The tabs, until stories 11.7 and 11.8 fill them: where to find the same thing today. */
  runsSoon: "Workflow runs will list here. Until then, the Workflows page's runs drawer lists them.",
  logsSoon: "Your app's logs will show here. Until then, the Workflows page's logs drawer shows them.",
  failingSoon: "Failing workflows will list here. Until then, the Workflow failures card counts them.",
  openRuns: "Open runs on Workflows",
  openLogs: "Open logs on Workflows",
} as const;
