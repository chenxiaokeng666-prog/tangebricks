#!/usr/bin/env node
/**
 * scripts/measure-password-hash.ts
 *
 * Implements `pnpm auth:hash-bench` (story 6.10): the time one password hash takes inside workerd (Miniflare, the
 * runtime the Workers platform runs), for core-auth's current parameters, Better Auth's legacy default and the other
 * candidates the story weighed. Each request does exactly one hash and nothing else, so its time is CPU time on an
 * otherwise idle machine; a no-op request is measured too, as the floor.
 *
 * Numbers depend on the machine; compare them with each other, not with another machine's. workerd has a PBKDF2
 * iteration cap ("iteration counts above N are not supported") that local workerd does not apply; on the platform it is
 * reported as 100,000, so the PBKDF2 rows above that are measurements only, not options to rely on.
 *
 * Usage:
 *   node scripts/measure-password-hash.ts [--runs 15]
 */
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const runsArg = process.argv.indexOf("--runs");
const RUNS = runsArg > 0 ? Math.max(3, Number(process.argv[runsArg + 1]) || 15) : 15;

const CANDIDATES: Array<{ id: string; label: string }> = [
  { id: "noop", label: "no-op request (floor)" },
  { id: "current", label: "core-auth hashPassword (current parameters)" },
  { id: "legacy", label: "Better Auth default scrypt N=2^14 r=16 p=1 (legacy)" },
  { id: "s14r8p1", label: "scrypt N=2^14 r=8 p=1 (below OWASP)" },
  { id: "s13r8p10", label: "scrypt N=2^13 r=8 p=10 (OWASP minimum)" },
  { id: "s14r8p5", label: "scrypt N=2^14 r=8 p=5 (OWASP minimum)" },
  { id: "s15r8p3", label: "scrypt N=2^15 r=8 p=3 (OWASP minimum)" },
  { id: "pb256_600k", label: "PBKDF2-SHA256 600,000 (OWASP; above the platform cap)" },
  { id: "pb256_100k", label: "PBKDF2-SHA256 100,000 (platform cap; below OWASP)" },
  { id: "pb512_220k", label: "PBKDF2-SHA512 220,000 (OWASP; above the platform cap)" },
];

const ENTRY = `
import { scrypt } from "node:crypto";
import { hashPassword } from "./bricks/core-auth/src/password.ts";
const enc = new TextEncoder();
const PASSWORD = "correct-horse-battery-staple";
const SALT = "0123456789abcdef0123456789abcdef";
function sc(N, r, p, dkLen) {
  return new Promise((resolve, reject) =>
    scrypt(PASSWORD, SALT, dkLen, { N, r, p, maxmem: 2 * 128 * N * r }, (error, key) => (error ? reject(error) : resolve(key))),
  );
}
async function pb(hash, iterations, bits) {
  const key = await crypto.subtle.importKey("raw", enc.encode(PASSWORD), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash, salt: enc.encode(SALT), iterations }, key, bits);
}
const RUN = {
  noop: async () => {},
  current: () => hashPassword(PASSWORD),
  legacy: () => sc(16384, 16, 1, 64),
  s14r8p1: () => sc(16384, 8, 1, 32),
  s13r8p10: () => sc(8192, 8, 10, 32),
  s14r8p5: () => sc(16384, 8, 5, 32),
  s15r8p3: () => sc(32768, 8, 3, 32),
  pb256_600k: () => pb("SHA-256", 600000, 256),
  pb256_100k: () => pb("SHA-256", 100000, 256),
  pb512_220k: () => pb("SHA-512", 220000, 512),
};
export default {
  async fetch(request) {
    const run = RUN[new URL(request.url).searchParams.get("c")];
    if (!run) return new Response("unknown candidate", { status: 404 });
    try {
      await run();
      return new Response("ok");
    } catch {
      return new Response("failed", { status: 500 });
    }
  },
};
`;

const bundled = await build({
  stdin: { contents: ENTRY, resolveDir: repoRoot, loader: "ts", sourcefile: "password-bench-entry.ts" },
  bundle: true,
  format: "esm",
  platform: "neutral",
  external: ["node:*"],
  write: false,
});

const mf = new Miniflare(
  convertV4MiniflareOptions({
    name: "password-bench",
    modules: true,
    script: bundled.outputFiles[0]!.text,
    compatibilityDate: "2026-10-01",
    compatibilityFlags: ["nodejs_compat"],
  } as never),
);
const url = await mf.ready;
try {
  console.log(`one hash per request, ${RUNS} runs after one warm-up (ms)`);
  console.log(`${"candidate".padEnd(56)} ${"median".padStart(8)} ${"min".padStart(8)} ${"max".padStart(8)}`);
  for (const candidate of CANDIDATES) {
    const warm = await mf.dispatchFetch(`${url}?c=${candidate.id}`);
    if ((await warm.text()) !== "ok") {
      console.log(`${candidate.label.padEnd(56)} failed in workerd`);
      continue;
    }
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const start = performance.now();
      await (await mf.dispatchFetch(`${url}?c=${candidate.id}`)).text();
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)]!;
    console.log(`${candidate.label.padEnd(56)} ${median.toFixed(1).padStart(8)} ${times[0]!.toFixed(1).padStart(8)} ${times.at(-1)!.toFixed(1).padStart(8)}`);
  }
} finally {
  await mf.dispose();
}
