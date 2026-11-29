# Changelog

## 1.1.0 — Workers AI provider and hard cost caps (story 3.5)

- **Workers AI adapter** (`WorkersAiAdapter`, provider `workers-ai`): generation through the Worker's `AI` binding, no
  key and no external account. The routes register it whenever the binding is present; without it, generate still
  answers `503 NOT_CONFIGURED`. The brick declares the binding (`bindings: { "AI": "ai" }`), so every assembled app with
  llm-gateway gets `"ai": { "binding": "AI" }` in its wrangler.jsonc and Studio attaches it on deploy. Each call has a
  30-second time limit (`504 PROVIDER_TIMEOUT`).
- **Daily call caps** (migration 0003, table `ai_daily_call_counters`): `dailyCallCap` (whole app, default 200 per UTC
  day) and `workspaceDailyCallCap` (per workspace, default 50). A slot is taken atomically before the model is called;
  over the cap answers `429 DAILY_CAP_REACHED`, a counter error refuses the call (`503 DAILY_CAP_UNAVAILABLE`), and 0
  turns generation off.
- **Defaults are cheap**: `models` is `@cf/ibm-granite/granite-4.0-h-micro:0.1:0.5` and `maxTokens` 256 (was
  `gpt-4o-mini:1:2` and 4096).
- **maxTokens is clamped**: a request asking for more than the ceiling gets the ceiling instead of `400`. A value that is
  not a whole number of 1 or more is still `400`.
- **Idempotency-Key**: a repeated key in the same workspace answers `409 IDEMPOTENCY_KEY_REUSED` and never reaches the
  model or the wallet (table `ai_request_keys`).
- **Usage**: a provider that reports no token usage is billed the whole reservation.
- **The account's cost is covered**: a call whose Workers AI attempt timed out or came back empty is charged the whole
  reservation, not refunded. Each provider attempt takes its own daily slot, and nothing falls back after a timeout.
- **Hard maxima**: `dailyCallCap` and `workspaceDailyCallCap` at most 5000, `maxTokens` at most 4096. The global cap is
  per app database, so per environment. A cheap balance read comes before the slots; the workspace slot is taken first.
- **Idempotency keys** store the user, return the first call's `logId` on a replay, and expire (24 hours used, 10
  minutes pending).
- **Workers AI errors** are logged as class, code and a short hash only.
- The `ai` binding may only be declared by a first-party brick with isolation `none`, under a name nothing else uses.

## 1.0.0 — initial versioned release
