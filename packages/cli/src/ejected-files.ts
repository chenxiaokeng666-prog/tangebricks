// Files eject adds that the assembler does not write (story 6.6): the database hand-over script, the GitHub Actions
// deploy workflow, the static-asset fallback the Tangebricks deploy wrapper used to provide, and a .gitattributes that
// keeps the migrations byte for byte. Generic: none of it knows a brick.
import { readFileSync } from "node:fs";
import ts from "typescript";

/** Where the hand-over script lands in the ejected folder (run with `npm run adopt-database -- --remote`). */
export const ADOPT_SCRIPT = "scripts/adopt-database.mjs";
/** The deploy workflow the builder's repository runs. */
export const DEPLOY_WORKFLOW = ".github/workflows/deploy.yml";
/** The ejected app's static-asset fallback (only when the app has public/ files and an assets binding). */
export const ASSETS_MODULE = "src/ejected-assets.ts";
/** The repository secrets the deploy workflow reads; wrangler takes them from the environment. */
export const WORKFLOW_SECRETS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"] as const;
/** The GitHub Actions the workflow uses, at the major versions this repository's own CI runs. */
export const WORKFLOW_ACTIONS = { checkout: "actions/checkout@v7", setupNode: "actions/setup-node@v7" } as const;
/** The Node.js major the workflow builds with (this repository's own CI uses the same). */
const WORKFLOW_NODE = "24";

/**
 * The hand-over script as plain JavaScript: the TypeScript source in this package (checked and tested here), with its
 * types removed. It imports only `node:` modules, so it runs with `node` and nothing installed but wrangler.
 */
export function adoptScript(header: string): string {
  const source = readFileSync(new URL("./adopt-database.ts", import.meta.url), "utf8");
  const out = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true, removeComments: false },
  });
  return `${header}\n${out.outputText.replace(/\r\n/g, "\n")}`;
}

/** Keeps the migrations' bytes as eject wrote them: their sha256 is compared with what ran on the database. */
export const GITATTRIBUTES = [
  "# The migrations are compared by sha256 with the ones that ran on the database (the readiness check and the hand-over",
  "# script): git must never convert their line endings.",
  "migrations/*.sql -text",
  "",
].join("\n");

/** The workflow: install, type-check, build, refuse an unset database id, check the hand-over, migrate, deploy. */
export function deployWorkflow(binding: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(binding)) throw new Error(`"${binding}" is not a binding name`);
  const secrets = WORKFLOW_SECRETS.map((name) => `          ${name}: \${{ secrets.${name} }}`);
  return [
    "# Deploys this app to Cloudflare on every push to main, and by hand from the Actions tab (Run workflow).",
    "#",
    "# Before the first run:",
    "# - set database_id in wrangler.jsonc to your D1 database's id;",
    "# - add two repository secrets (Settings > Secrets and variables > Actions): CLOUDFLARE_API_TOKEN, a scoped API token",
    "#   that can edit Workers scripts and D1 on your account, and CLOUDFLARE_ACCOUNT_ID;",
    "# - set the Worker's own secrets once with `npx wrangler secret put <NAME>` (see .dev.vars.example);",
    "# - if a Tangebricks deploy migrated the database, run `npm run adopt-database -- --remote` once (README).",
    "#",
    "# Only the wrangler steps see the Cloudflare secrets; installing and building run without them.",
    "name: Deploy",
    "",
    "on:",
    "  push:",
    "    branches: [main]",
    "  workflow_dispatch:",
    "",
    "permissions:",
    "  contents: read",
    "",
    "concurrency:",
    "  group: deploy",
    "  cancel-in-progress: false",
    "",
    "jobs:",
    "  deploy:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Check out",
    `        uses: ${WORKFLOW_ACTIONS.checkout}`,
    "      - name: Set up Node.js",
    `        uses: ${WORKFLOW_ACTIONS.setupNode}`,
    "        with:",
    `          node-version: "${WORKFLOW_NODE}"`,
    "          cache: npm",
    "      - name: Install",
    "        run: npm ci",
    "      - name: Type-check",
    "        run: npm run typecheck",
    "      - name: Build",
    "        run: npm run build",
    "      - name: Check that wrangler.jsonc names the database",
    "        run: |",
    "          if grep -q REPLACE_AT_DEPLOY wrangler.jsonc; then",
    `            echo "::error file=wrangler.jsonc::set database_id to your D1 database's id (npx wrangler d1 create <name> prints it)"`,
    "            exit 1",
    "          fi",
    "      - name: Check that no migration hand-over is due",
    "        run: npm run adopt-database -- --remote --check",
    "        env:",
    ...secrets,
    "      - name: Apply migrations",
    `        run: npx wrangler d1 migrations apply ${binding} --remote`,
    "        env:",
    ...secrets,
    "      - name: Deploy",
    "        run: npx wrangler deploy",
    "        env:",
    ...secrets,
    "",
  ].join("\n");
}

/**
 * The security headers a Tangebricks deploy adds to every static asset in public mode (packages/deploy gate.ts
 * ASSET_SECURITY_HEADERS; a test keeps the two equal): no framing, no type sniffing, a trimmed referrer and a same-origin CSP.
 */
export const ASSET_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

/** The ejected app's static-asset fallback, as a module of its own. */
export function assetsModule(header: string): string {
  return [
    header,
    "// The files in public/ (the landing page and its script and styles). wrangler.jsonc sends every request to the Worker",
    "// first (`run_worker_first`); a GET or HEAD that no route of the app answers is looked up here, and served with these",
    "// security headers. A path with no file stays a 404. On Tangebricks the deploy's wrapper did this in front of the app.",
    "",
    "export interface AssetFetcher {",
    "  fetch(request: Request): Promise<Response>;",
    "}",
    "",
    `export const ASSET_SECURITY_HEADERS: Readonly<Record<string, string>> = ${JSON.stringify(ASSET_SECURITY_HEADERS, null, 2)};`,
    "",
    "/** An asset response with the security headers (a CSP the asset already carries is kept, with frame-ancestors added). */",
    "export function withAssetSecurityHeaders(response: Response): Response {",
    "  const headers = new Headers(response.headers);",
    '  const csp = headers.get("content-security-policy");',
    "  for (const [name, value] of Object.entries(ASSET_SECURITY_HEADERS)) {",
    '    if (name === "content-security-policy" && csp) {',
    "      if (!/frame-ancestors/i.test(csp)) headers.set(name, `${csp}; frame-ancestors 'none'`);",
    "    } else headers.set(name, value);",
    "  }",
    "  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });",
    "}",
    "",
    "/** The file a GET or HEAD asks for, with the security headers; undefined when there is none (the app answers 404). */",
    "export async function serveAsset(request: Request, assets: AssetFetcher | undefined): Promise<Response | undefined> {",
    '  if (!assets || (request.method !== "GET" && request.method !== "HEAD")) return undefined;',
    "  const response = await assets.fetch(request);",
    "  if (response.status === 404) return undefined;",
    "  return withAssetSecurityHeaders(response);",
    "}",
    "",
  ].join("\n");
}

/** Where the fallback is wired in: just before the entry's default export. */
const ENTRY_EXPORT = "\nexport default {\n  fetch: app.fetch,";

/** The entry with the asset fallback wired in as the app's not-found handler, or undefined when the entry has another shape. */
export function wireAssets(entry: string, binding: string): string | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(binding) || !entry.includes(ENTRY_EXPORT) || entry.includes("app.notFound(")) return undefined;
  const importLine = `import { serveAsset } from "./ejected-assets.ts";\nimport type { AssetFetcher } from "./ejected-assets.ts";\n`;
  const lastImport = entry.lastIndexOf("\nimport ");
  if (lastImport < 0) return undefined;
  const afterImports = entry.indexOf("\n", lastImport + 1) + 1;
  const handler = [
    "",
    "// Ejected: a GET or HEAD no route answered is served from public/ (src/ejected-assets.ts), as Tangebricks served it.",
    `app.notFound(async (c) => (await serveAsset(c.req.raw, (c.env as { ${binding}?: AssetFetcher } | undefined)?.${binding})) ?? c.text("404 Not Found", 404));`,
  ].join("\n");
  const withImport = `${entry.slice(0, afterImports)}${importLine}${entry.slice(afterImports)}`;
  return withImport.replace(ENTRY_EXPORT, `${handler}\n${ENTRY_EXPORT}`);
}
