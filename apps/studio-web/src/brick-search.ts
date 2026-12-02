import type { CatalogBrickManifest } from "./types.ts";

/**
 * A search matches a brick when its id, name, summary, category or a capability contains the query, or when each word of
 * the query is in those or starts one of the brick's `ui.keywords` ("integration" finds public-api-keys). The same rule
 * as the MCP `search_bricks` tool (story 4.8).
 */
export function brickMatchesSearch(manifest: CatalogBrickManifest, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const ui = manifest.ui;
  const provides = manifest.provides ?? [];
  const haystack = `${manifest.id} ${ui?.displayName ?? manifest.id} ${ui?.summary ?? ""} ${ui?.category ?? "developer"} ${provides.join(" ")}`.toLowerCase();
  if (haystack.includes(q)) return true;
  const keywords = ui?.keywords ?? [];
  const words = q.split(/\s+/).filter(Boolean);
  return words.every((w) => haystack.includes(w) || keywords.some((k) => k.startsWith(w)));
}
