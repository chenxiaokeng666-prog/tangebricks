import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

// Story 3.11: this file used to keep the tree "clean" by running `git checkout -- evidence/` after each test, which threw
// away any uncommitted evidence change a developer had, and it staged a marker file in the real repository's index to
// make the tree dirty, which every test reading `git status` in parallel saw (and an interrupted run left behind). It now
// compares evidence/ byte for byte instead of resetting it, and proves the dirty-tree refusal in a throwaway git
// repository. It runs in the node-serial project (vitest.node-serial.config.ts), so no other test shares .evidence-run/.

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const vitestBin = join(repoRoot, "node_modules", "vitest", "vitest.mjs");
const fixtureTest = join(repoRoot, "scripts", "test", "fixtures", "clean-tree-attach.node.test.ts");
const refreshScript = join(repoRoot, "scripts", "refresh-evidence.ts");
const runDir = join(repoRoot, ".evidence-run");

/** Every file under evidence/ with the sha-256 of its bytes, so a run that rewrites any of them is caught. */
function snapshotEvidence(dir = join(repoRoot, "evidence")): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(repoRoot, full).replace(/\\/g, "/")] = createHash("sha256").update(readFileSync(full)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "core.hooksPath=", "-c", "commit.gpgsign=false", "-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

describe("UC0.7 clean tree evidence separation and refresh", () => {
  afterEach(() => {
    // .evidence-run/ is the untracked run directory (gitignored); every vitest run rewrites it.
    rmSync(runDir, { recursive: true, force: true });
  });

  it("running vitest on test attaching evidence leaves tracked evidence/ untouched and writes to .evidence-run/", () => {
    const before = snapshotEvidence();
    const startedAt = Date.now();

    const res = spawnSync(process.execPath, [vitestBin, "run", fixtureTest, "--config", "vitest.config.ts"], { cwd: repoRoot, encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);

    // Not one byte of evidence/ changed, whatever state (clean or with uncommitted edits) it was in before.
    expect(snapshotEvidence()).toEqual(before);

    // Output must land in untracked .evidence-run/, written by this run.
    const attached = join(runDir, "h5-control.json");
    expect(existsSync(attached), ".evidence-run/h5-control.json must exist").toBe(true);
    expect(existsSync(join(runDir, "raw-results.json")), ".evidence-run/raw-results.json must exist").toBe(true);
    const body = JSON.parse(readFileSync(attached, "utf8")) as { cleanTreeFixture?: boolean; timestamp?: string };
    expect(body.cleanTreeFixture).toBe(true);
    expect(Date.parse(body.timestamp ?? "")).toBeGreaterThanOrEqual(startedAt - 1000);
  });

  it("POC_EVIDENCE_DIR override redirects reporter output to specified directory", () => {
    const customDir = mkdtempSync(join(tmpdir(), "poc-evidence-override-"));
    try {
      const res = spawnSync(process.execPath, [vitestBin, "run", fixtureTest, "--config", "vitest.config.ts"], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, POC_EVIDENCE_DIR: customDir },
      });
      expect(res.status).toBe(0);
      expect(existsSync(join(customDir, "h5-control.json"))).toBe(true);
      expect(existsSync(join(customDir, "raw-results.json"))).toBe(true);
    } finally {
      rmSync(customDir, { recursive: true, force: true });
    }
  });

  it("evidence:refresh refuses to run on a dirty tree with EVIDENCE_REFRESH_DIRTY_TREE", () => {
    expect(existsSync(refreshScript), "scripts/refresh-evidence.ts must exist").toBe(true);

    // A throwaway repository holding the real refresh script and its helpers (they import nothing else), committed
    // clean, then made dirty with one untracked file. The real repository and its index are never touched.
    const repo = mkdtempSync(join(tmpdir(), "evidence-refresh-dirty-"));
    try {
      mkdirSync(join(repo, "scripts", "lib"), { recursive: true });
      for (const rel of ["scripts/refresh-evidence.ts", "scripts/lib/evidence-stamp.ts", "scripts/lib/refresh-evidence-core.ts"]) {
        copyFileSync(join(repoRoot, rel), join(repo, rel));
      }
      writeFileSync(join(repo, "package.json"), '{ "type": "module", "private": true }\n', "utf8");
      git(repo, "init", "-q");
      git(repo, "add", "-A");
      git(repo, "commit", "-q", "-m", "init");
      expect(git(repo, "status", "--porcelain").trim()).toBe("");

      writeFileSync(join(repo, "dirty-marker-test.tmp"), "dirty-tree-marker", "utf8");
      const res = spawnSync(process.execPath, [join(repo, "scripts", "refresh-evidence.ts")], { cwd: repo, encoding: "utf8" });
      expect(res.status, res.stderr).toBe(1);
      expect(res.stderr).toContain("EVIDENCE_REFRESH_DIRTY_TREE");
      expect(res.stderr).toContain("dirty-marker-test.tmp");
      // It stopped before writing anything.
      expect(existsSync(join(repo, ".evidence-run"))).toBe(false);
      expect(existsSync(join(repo, "evidence"))).toBe(false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
    expect(existsSync(join(repoRoot, "dirty-marker-test.tmp"))).toBe(false);
  });
});
