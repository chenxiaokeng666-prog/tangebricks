import { createHash } from "node:crypto";
import { canonicalStringify, specHashCache } from "./util.ts";

/**
 * The spec's content hash (`sha256:<hex>`) for the Node-side importer (the CLI and the fidelity harness). The Worker-safe
 * twin is `computeSpecHashWeb` (spec-hash-web.ts): same bytes in, same hash out.
 */
export function computeSpecHash(spec: Record<string, unknown> | string | unknown[]): string {
  if (typeof spec === "object" && spec !== null) {
    const cached = specHashCache.get(spec);
    if (cached) return cached;
  }
  const hash = createHash("sha256");
  if (typeof spec === "string") {
    hash.update(Buffer.from(spec, "utf8"));
  } else if (Buffer.isBuffer(spec)) {
    hash.update(spec);
  } else {
    hash.update(Buffer.from(canonicalStringify(spec), "utf8"));
  }
  const result = `sha256:${hash.digest("hex")}`;
  if (typeof spec === "object" && spec !== null) {
    specHashCache.set(spec, result);
  }
  return result;
}
