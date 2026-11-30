import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { GLUE_SCAN_FILES, RENAME_SHIM_6_15, evaluateH12, scannedAsRecorded } from "../src/h12.ts";
import type { H12Result } from "../src/h12.ts";

// Story 6.15 rename shim (removed by story 6.16, when H12 is re-recorded live): a scanned file changed only by the
// @poc/* to @tangebricks/* package rename still matches the hash the live run took; any other edit does not.

const root = resolve(import.meta.dirname, "..", "..", "..");
const lf = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("H12 glue-scan hashes and the 6.15 rename shim", () => {
  const before = 'import { verdict } from "@poc/harness";\nexport const x = 1;\n';
  const renamed = before.replaceAll(RENAME_SHIM_6_15.to, RENAME_SHIM_6_15.from);

  test("an unchanged file, and a file changed only by the scope rename, match what was recorded", () => {
    expect(scannedAsRecorded(sha(before), before)).toBe(true);
    expect(renamed).toContain("@tangebricks/harness");
    expect(scannedAsRecorded(sha(before), renamed)).toBe(true);
  });

  test("any other edit, alone or on top of the rename, does not match", () => {
    for (const edited of [
      `${renamed}// a comment\n`,
      renamed.replace("x = 1", "x = 2"),
      renamed.replace("@tangebricks/harness", "@tangebricks/sdk"),
      renamed.replace("@tangebricks/harness", "@other/harness"),
      `${before}export const y = 2;\n`,
    ])
      expect(scannedAsRecorded(sha(before), edited), edited).toBe(false);
    // a name the run never had is not mapped into existence: a file that gained an @tangebricks/ import is a change
    const gained = 'import { verdict } from "./harness.ts";\nexport const x = 1;\n';
    expect(scannedAsRecorded(sha(gained), gained.replace("./harness.ts", "@tangebricks/harness"))).toBe(false);
    expect(scannedAsRecorded(undefined, before)).toBe(false);
  });

  test("the recorded live run still reports no glue code over the files as they are now, and not after another edit", () => {
    const calls = lf(join(root, "evidence", "deployed", "h12-calls.json"));
    const result = JSON.parse(lf(join(root, "evidence", "deployed", "h12-result.json"))) as H12Result;
    const sources = Object.fromEntries(GLUE_SCAN_FILES.map((p) => [p, lf(join(root, p))]));
    expect(evaluateH12({ callsText: calls, result, sources }).checks.noGlueCode).toBe(true);

    const edited = { ...sources, [GLUE_SCAN_FILES[4]]: `${sources[GLUE_SCAN_FILES[4]]}// edited after the run\n` };
    expect("noGlueCode" in evaluateH12({ callsText: calls, result, sources: edited }).checks).toBe(false);
  });
});
