/**
 * Story 3.4: every mutating route of a production brick checks a permission effectively (`requirePermission` from
 * @tangebricks/sdk, its refusal returned, before the body is read or anything written), or is exempt in its manifest with a
 * reason and the guard that protects it instead. The rules are in scripts/lib/route-permissions-core.ts.
 *
 * Production bricks (manifest `ui.maturity: "production"`) fail the gate; every other brick is reported only.
 *
 * Usage: node scripts/lint-route-permissions.ts [--bricks-dir <dir>]
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkBrick } from "./lib/route-permissions-core.ts";
import type { BrickInput, ExemptDecl, HelperDecl, PermissionDecl } from "./lib/route-permissions-core.ts";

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
      codePermissions: await loadCodePermissions(join(src, "permissions.ts")),
    });
  }
  return out;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let bricksDir = join(ROOT, "bricks");
  for (let i = 0; i < args.length; i++) if (args[i] === "--bricks-dir" && args[i + 1]) bricksDir = resolve(args[++i]!);

  const bricks = await collectBricks(bricksDir);
  let failures = 0;
  let reported = 0;
  let routeCount = 0;
  for (const brick of bricks) {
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
    `[route-permissions] OK: ${routeCount} mutating routes in ${bricks.length} bricks; every route of the ${production} production bricks checks a permission or is exempt with a reason and guard (${reported} reported in other bricks).`,
  );
}
