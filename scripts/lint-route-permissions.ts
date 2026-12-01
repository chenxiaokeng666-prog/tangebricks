/**
 * Story 3.4: every mutating route of a production brick checks a permission effectively (`requirePermission` from
 * @tangebricks/sdk, its refusal returned, before the body is read or anything written), or is exempt in its manifest with a
 * reason and the guard that protects it instead. The rules are in scripts/lib/route-permissions-core.ts.
 *
 * Production bricks (manifest `ui.maturity: "production"`) fail the gate; every other brick is reported only.
 *
 * Story 6.11: a brick that declares its routes (manifest `httpRoutes`) fails the gate, production or not, when the
 * declarations and the code differ (checkDeclarations: every registered route, GET included, is declared and every
 * declared route registered, with the same permission, exemption, query names and Idempotency-Key header), or when a
 * declared body schema is not exactly `z.toJSONSchema(<from>, { io: "input" })` of the zod schema its `src/routes.ts`
 * exports under that name. `--write-schemas` (`pnpm routes:schemas`) writes those schemas into the manifests instead.
 *
 * Usage: node scripts/lint-route-permissions.ts [--bricks-dir <dir>] [--write-schemas]
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { checkBrick, checkDeclarations } from "./lib/route-permissions-core.ts";
import type { BrickInput, ExemptDecl, HelperDecl, PermissionDecl, Problem, RouteDecl } from "./lib/route-permissions-core.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function walkSources(dir: string, acc: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walkSources(full, acc);
    else if (/\.(?:ts|tsx|js)$/.test(entry) && !entry.endsWith(".d.ts")) acc.push(full);
  }
}

/** The permission table exported by bricks/<id>/src/permissions.ts: its one exported `{ brick, permissions }`. */
async function loadCodePermissions(file: string): Promise<BrickInput["codePermissions"]> {
  if (!existsSync(file)) return undefined;
  const mod = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  const tables = Object.values(mod).filter(
    (v): v is NonNullable<BrickInput["codePermissions"]> => typeof v === "object" && v !== null && "brick" in v && "permissions" in v,
  );
  return tables.length === 1 ? tables[0] : undefined;
}

/** Reads every brick under `bricksDir` that has a manifest. */
export async function collectBricks(bricksDir: string, root: string = ROOT): Promise<BrickInput[]> {
  const out: BrickInput[] = [];
  for (const name of readdirSync(bricksDir).sort()) {
    const manifestPath = join(bricksDir, name, "brick.manifest.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      id: string;
      ui?: { maturity?: string };
      permissions?: PermissionDecl[];
      permissionExempt?: ExemptDecl[];
      permissionHelpers?: HelperDecl[];
      httpRoutes?: RouteDecl[];
    };
    const src = join(bricksDir, name, "src");
    const paths: string[] = [];
    if (existsSync(src) && statSync(src).isDirectory()) walkSources(src, paths);
    out.push({
      id: manifest.id,
      production: manifest.ui?.maturity === "production",
      files: paths.sort().map((full) => ({ path: relative(root, full).replace(/\\/g, "/"), text: readFileSync(full, "utf8") })),
      permissions: manifest.permissions ?? [],
      exempt: manifest.permissionExempt ?? [],
      helpers: manifest.permissionHelpers ?? [],
      ...(manifest.httpRoutes !== undefined ? { declared: manifest.httpRoutes } : {}),
      codePermissions: await loadCodePermissions(join(src, "permissions.ts")),
    });
  }
  return out;
}

/** A declared body schema as the code makes it: zod's JSON Schema of the request body (input), without `$schema`. */
export function bodyJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return rest;
}

/** Keys sorted at every level, so two JSON values compare by content. */
function canonical(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(sort(value));
}

/**
 * Story 6.11: every declared body schema of the brick in `brickDir` equals the code's (the zod schema `src/routes.ts`
 * exports under `body.from`). With `write`, a stale or missing one is written into the manifest instead. Returns the
 * problems and whether the manifest was rewritten.
 */
export async function checkBodySchemas(brickDir: string, write = false): Promise<{ problems: Problem[]; written: boolean }> {
  const manifestPath = join(brickDir, "brick.manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { id: string; ui?: { maturity?: string }; httpRoutes?: RouteDecl[] };
  const problems: Problem[] = [];
  const problem = (message: string) => problems.push({ brick: manifest.id, production: manifest.ui?.maturity === "production", message });
  const withBody = (manifest.httpRoutes ?? []).filter((r) => r.body !== undefined);
  if (withBody.length === 0) return { problems, written: false };
  const routesFile = join(brickDir, "src", "routes.ts");
  if (!existsSync(routesFile)) {
    problem("httpRoutes declares body schemas, but the brick has no src/routes.ts exporting them");
    return { problems, written: false };
  }
  const mod = (await import(pathToFileURL(routesFile).href)) as Record<string, unknown>;
  let changed = false;
  for (const route of withBody) {
    const body = route.body!;
    const schema = mod[body.from];
    if (!(schema instanceof z.ZodType)) {
      problem(`httpRoutes ${route.method} ${route.path}: src/routes.ts exports no zod schema named ${body.from}`);
      continue;
    }
    const fromCode = bodyJsonSchema(schema);
    if (canonical(fromCode) === canonical(body.schema)) continue;
    if (write) {
      body.schema = fromCode;
      changed = true;
    } else problem(`httpRoutes ${route.method} ${route.path}: its body schema differs from ${body.from} in src/routes.ts (run pnpm routes:schemas)`);
  }
  if (changed) writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  return { problems, written: changed };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let bricksDir = join(ROOT, "bricks");
  for (let i = 0; i < args.length; i++) if (args[i] === "--bricks-dir" && args[i + 1]) bricksDir = resolve(args[++i]!);
  const writeSchemas = args.includes("--write-schemas");

  const bricks = await collectBricks(bricksDir);
  let failures = 0;
  let reported = 0;
  let routeCount = 0;
  let declaredCount = 0;
  for (const name of readdirSync(bricksDir).sort()) {
    if (!existsSync(join(bricksDir, name, "brick.manifest.json"))) continue;
    const { problems, written } = await checkBodySchemas(join(bricksDir, name), writeSchemas);
    if (written) console.log(`[route-permissions] wrote the body schemas of ${name}`);
    for (const p of problems) {
      failures++;
      console.error(`[route-permissions] FAIL ${p.brick}: ${p.message}`);
    }
  }
  for (const brick of bricks) {
    // Story 6.11: declarations that differ from the code fail, whatever the brick's maturity.
    for (const p of checkDeclarations(brick)) {
      failures++;
      console.error(`[route-permissions] FAIL ${p.brick}: ${p.message}`);
    }
    declaredCount += brick.declared?.length ?? 0;
    const { routes, problems } = checkBrick(brick);
    routeCount += routes.length;
    if (brick.production) {
      for (const p of problems) {
        failures++;
        console.error(`[route-permissions] FAIL ${p.brick}: ${p.message}`);
      }
    } else if (problems.length > 0) {
      // Not production: reported, one line per brick, and never failing.
      reported += problems.length;
      console.log(`[route-permissions] report ${brick.id} (not production): ${problems.length} unchecked, e.g. ${problems[0]!.message}`);
    }
  }
  if (failures > 0) {
    console.error(`[route-permissions] ${failures} problem(s) in production bricks.`);
    process.exit(1);
  }
  const production = bricks.filter((b) => b.production).length;
  console.log(
    `[route-permissions] OK: ${routeCount} mutating routes in ${bricks.length} bricks; every route of the ${production} production bricks checks a permission or is exempt with a reason and guard (${reported} reported in other bricks); ${declaredCount} declared routes in ${bricks.filter((b) => b.declared !== undefined).length} bricks match their code.`,
  );
}
