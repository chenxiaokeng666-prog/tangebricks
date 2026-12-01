import { canonicalStringify } from "./util.ts";

/**
 * Story 6.13: the spec hash through WebCrypto, for the Worker entry (`@tangebricks/integrations/worker`). It hashes exactly
 * what `computeSpecHash` hashes (the text as UTF-8, or the canonical JSON of an already parsed spec), so a spec imported in
 * Studio and by the CLI carries the same `specHash`.
 */
export async function computeSpecHashWeb(spec: Record<string, unknown> | string | unknown[]): Promise<string> {
  const text = typeof spec === "string" ? spec : canonicalStringify(spec);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `sha256:${hex}`;
}
