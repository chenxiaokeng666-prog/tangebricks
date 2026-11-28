# Reference AI SaaS (`reference-ai-saas`)

A starter for an AI SaaS that strangers can sign up to on day one. It is the AI Credits SaaS starter with a real identity
and a public landing page:

- **Identity:** core-auth (email sign-up and sign-in, cookie sessions). Studio generates `BETTER_AUTH_SECRET` on the first
  approved preview deploy; GitHub sign-in is optional.
- **Bricks:** multi-workspace, core-auth, credit-wallet, subscription-plans, metered-usage, vector-memory, public-api-keys,
  edge-traffic-armor and dynamic-entities, each at production or beta tier.
- **Landing page:** `public/` (`index.html`, `app.js`, `styles.css`): sign-up and sign-in forms that call core-auth on the
  same origin, then a "create workspace" form that calls multi-workspace.

## Using it

1. In Studio, create a project from the **Reference AI SaaS** template (or apply `reference-ai-saas.blueprint.json`).
2. Deploy preview. Studio generates `BETTER_AUTH_SECRET` and uploads the landing page with the Worker.
3. Open the preview's workers.dev address. The page loads without any access key: sign up, sign in and create a workspace.
4. Change the page by editing the files under `public/`, then copy them into the blueprint:

   ```
   node scripts/check-templates.ts --sync-assets --no-workerd
   pnpm format
   ```

   `pnpm studio:templates:check` fails while the blueprint's `assets` and `public/` differ. In a Studio project, the page is
   the project's `assets` (the `set_assets` op).

Because the identity is core-auth, the app is deployed in public mode: `/api/*`, `GET /healthz` and the page need no key,
and every `/api` route that needs a user answers 401 to a caller with no session. The control-plane routes (`/__px/*`, the
graph Workflow trigger), the proof routes and `/readyz` keep the access key. See "Public app mode" in `docs/live-deploy.md`.

The page talks only to its own origin, and the session lives in core-auth's `HttpOnly` cookie. core-auth also returns the
session token in the sign-up and sign-in JSON (for bearer clients); `app.js` deletes it from each parsed answer and never
keeps or stores it. Every asset is served with `Content-Security-Policy` (own origin only, `frame-ancestors 'none'`),
`X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`, so keep script and styles in
files (no inline code).

A Studio project holds at most 50 asset files and 512 KiB of text (its blueprint state is one stored row); the deploy
tool's own limits (25 MiB per file, 50 MiB in all) apply to sites deployed from files.
