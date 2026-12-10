// Story 12.3 (epic R8): no VAPID private key value is in the studio-web production bundle or in the repository.
//
// The bundle: a production `vite build` (in memory) made while the build's environment holds a fresh private key under
// every name Vite could expose (VAPID_PRIVATE_KEY and VITE_VAPID_PRIVATE_KEY) carries neither that value nor the
// variable's name. The repository: no tracked file assigns VAPID_PRIVATE_KEY a value (the keys are made per run, the
// owner's real one is a wrangler secret), and Studio's wrangler.jsonc names it only in comments. The key-making script
// refuses to write a pair inside the repository.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import type { Rolldown } from "vite";
import { describe, expect, it } from "vitest";
import { generateVapidPair } from "../../../scripts/lib/vapid-pair.ts";

const studioWebRoot = resolve(import.meta.dirname, "..");
const repoRoot = resolve(studioWebRoot, "..", "..");

/** A value assigned to VAPID_PRIVATE_KEY: `VAPID_PRIVATE_KEY=...`, `VAPID_PRIVATE_KEY: "..."`, `"VAPID_PRIVATE_KEY": "..."`. */
const ASSIGNED = /VAPID_PRIVATE_KEY["']?\s*[:=]\s*["'`]?([A-Za-z0-9_+/-]{32,})/g;

describe("the VAPID private key", () => {
  it("is not in the studio-web production bundle, even when the build's environment holds one", async () => {
    const { privateKey } = await generateVapidPair();
    const saved = { NODE_ENV: process.env.NODE_ENV, a: process.env.VAPID_PRIVATE_KEY, b: process.env.VITE_VAPID_PRIVATE_KEY };
    process.env.NODE_ENV = "production";
    process.env.VAPID_PRIVATE_KEY = privateKey;
    process.env.VITE_VAPID_PRIVATE_KEY = privateKey;
    let result: Awaited<ReturnType<typeof build>>;
    try {
      result = await build({
        root: studioWebRoot,
        configFile: resolve(studioWebRoot, "vite.config.ts"),
        mode: "production",
        logLevel: "silent",
        build: { write: false },
      });
    } finally {
      for (const [name, value] of [
        ["NODE_ENV", saved.NODE_ENV],
        ["VAPID_PRIVATE_KEY", saved.a],
        ["VITE_VAPID_PRIVATE_KEY", saved.b],
      ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
    const files = ((Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[]).flatMap((o) => o.output);
    expect(files.length).toBeGreaterThan(0);
    const standard = privateKey.replace(/-/g, "+").replace(/_/g, "/");
    for (const file of files) {
      const text = file.type === "chunk" ? file.code : typeof file.source === "string" ? file.source : Buffer.from(file.source).toString("latin1");
      expect(text, file.fileName).not.toContain(privateKey);
      expect(text, file.fileName).not.toContain(standard);
      expect(text, file.fileName).not.toContain("VAPID_PRIVATE_KEY");
    }
  }, 240_000);

  it("is assigned no value in any tracked file, and wrangler.jsonc names it only in comments", () => {
    const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
      .split("\0")
      .filter((f) => f && !/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pack|wasm|zip|gz)$/i.test(f));
    const hits: string[] = [];
    for (const file of tracked) {
      let text: string;
      try {
        text = readFileSync(join(repoRoot, file), "utf8");
      } catch {
        continue;
      }
      if (!text.includes("VAPID_PRIVATE_KEY")) continue;
      for (const match of text.matchAll(ASSIGNED)) hits.push(`${file}: ${match[0].slice(0, 40)}`);
    }
    expect(hits).toEqual([]);
    const wrangler = readFileSync(join(repoRoot, "apps/studio-api/wrangler.jsonc"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"));
    expect(wrangler.join("\n")).not.toContain("VAPID_PRIVATE_KEY");
  });

  it("the key-making script refuses a folder in the repository and writes a pair outside it, printing only the public key", async () => {
    const run = (dir: string) =>
      spawnSync(process.execPath, [join(repoRoot, "scripts/vapid-keys.ts"), "--state-dir", dir], { cwd: repoRoot, encoding: "utf8" });
    const inside = run(join(repoRoot, "out", "vapid-should-not-exist"));
    expect(inside.status).toBe(2);
    expect(inside.stderr).toContain("inside the repository");
    const outside = mkdtempSync(join(tmpdir(), "vapid-"));
    try {
      const made = run(outside);
      expect(made.status, made.stderr).toBe(0);
      const saved = JSON.parse(readFileSync(join(outside, "vapid.json"), "utf8")) as { publicKey: string; privateKey: string };
      expect(readFileSync(join(outside, "vapid-private-key.txt"), "utf8")).toBe(saved.privateKey);
      expect(made.stdout).toContain(`VAPID_PUBLIC_KEY=${saved.publicKey}`);
      expect(`${made.stdout}${made.stderr}`).not.toContain(saved.privateKey);
      const again = run(outside);
      expect(again.status).toBe(2);
      expect(again.stderr).toContain("already holds a VAPID pair");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
