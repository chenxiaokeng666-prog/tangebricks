#!/usr/bin/env node
/**
 * scripts/vapid-keys.ts (story 12.3): makes a VAPID key pair for Studio's push and writes it to a folder OUTSIDE the
 * repository, never to the terminal (only the public key is printed).
 *
 *   node scripts/vapid-keys.ts --state-dir <outside the repo>
 *
 * Writes <state-dir>/vapid.json ({ publicKey, privateKey, createdAt }) and <state-dir>/vapid-private-key.txt (the
 * private key alone, for `pnpm exec wrangler secret put VAPID_PRIVATE_KEY < ...` run from apps/studio-api), both
 * readable by the owner only. A temporary test deploy makes a fresh pair into its run's state folder and discards it at
 * teardown; the hosted Studio's real pair is made by the owner (docs/push-vapid-keys.md). Refuses a folder inside the
 * repository and one that already holds a pair (a pair is never overwritten: a new one means a rotation).
 */
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { generateVapidPair } from "./lib/vapid-pair.ts";

const REPO = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** True when `dir` is the repository or inside it (compared after resolving links, case-insensitively on Windows). */
export function insideRepository(dir: string, repo = REPO): boolean {
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : resolve(p));
  const norm = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  const rel = relative(norm(real(repo)), norm(real(dir)));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !/^[a-z]:/i.test(rel));
}

async function main(argv: string[]): Promise<number> {
  const at = argv.indexOf("--state-dir");
  const dir = at >= 0 ? argv[at + 1] : undefined;
  if (!dir) {
    console.error("usage: node scripts/vapid-keys.ts --state-dir <a folder outside the repository>");
    return 2;
  }
  const target = resolve(dir);
  if (insideRepository(target)) {
    console.error("refused: the state folder is inside the repository; a private key must never be written there");
    return 2;
  }
  const json = resolve(target, "vapid.json");
  const privateFile = resolve(target, "vapid-private-key.txt");
  if (existsSync(json) || existsSync(privateFile)) {
    console.error(`refused: ${target} already holds a VAPID pair (a new pair is a rotation: use a new folder)`);
    return 2;
  }
  mkdirSync(target, { recursive: true });
  const pair = await generateVapidPair();
  writeFileSync(json, `${JSON.stringify({ ...pair, createdAt: new Date().toISOString() }, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(privateFile, pair.privateKey, { mode: 0o600 });
  for (const file of [json, privateFile]) {
    try {
      chmodSync(file, 0o600);
    } catch {
      // Windows keeps its own ACLs; the folder is the owner's.
    }
  }
  console.log(`VAPID_PUBLIC_KEY=${pair.publicKey}`);
  console.log(
    `The private key is in ${privateFile} (not printed). From apps/studio-api, set it with: pnpm exec wrangler secret put VAPID_PRIVATE_KEY < "${privateFile}"`,
  );
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
