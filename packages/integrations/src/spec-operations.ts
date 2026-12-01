import { ReportCollector } from "./report.ts";
import { detectSpecVersion, expandServerVariables } from "./servers.ts";
import { isPlainObject, sanitizeOperationId } from "./util.ts";
import { extractOpenApi3Operations } from "./openapi3.ts";
import { extractGoogleDiscoveryOperations } from "./discovery.ts";
import { swagger2ToOpenApi3 } from "./swagger2.ts";
import type { ImportSpecFormat } from "./types.ts";

// Story 6.13: what an import preview needs to know about a spec before any curation exists: its dialect, its server
// URLs and every operation it defines, in the order the importer reads them.

export interface SpecOperationSummary {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly label: string;
}

/** The importer format for a parsed spec (Swagger 2.0 is read through its OpenAPI 3 up-conversion). */
export function specFormatOf(spec: Record<string, unknown> | unknown[]): ImportSpecFormat {
  const detected = detectSpecVersion(spec);
  if (detected === "swagger2") return "swagger2";
  if (detected === "google-discovery") return "google-discovery";
  return "openapi3";
}

/** Every operation the importer extracts from the spec, in its stable extraction order, with no curation and no cap. */
export function listSpecOperations(spec: Record<string, unknown> | unknown[]): SpecOperationSummary[] {
  const { extracted } = extractForListing(spec);
  return [...extracted.values()].map((op) => ({ operationId: op.operationId, method: op.method, path: op.path, label: op.label }));
}

/**
 * Story 6.14: for each name that is ambiguous (a collision group's shared base id, or a raw spec id that sanitizes to it),
 * the operation ids of the group. The same rule `includeOperations` applies (merge.ts): such a name selects nothing.
 */
export function ambiguousOperationIds(spec: Record<string, unknown> | unknown[]): Map<string, string[]> {
  const { extracted, report } = extractForListing(spec);
  const out = new Map<string, string[]>();
  for (const e of report.entries) {
    if (e.code !== "OPERATION_ID_COLLISION" || typeof e.to !== "string" || !extracted.has(e.to) || typeof e.from !== "string") continue;
    const list = out.get(sanitizeOperationId(e.from)) ?? [];
    if (!list.includes(e.to)) list.push(e.to);
    out.set(sanitizeOperationId(e.from), list);
    out.set(e.from, list);
  }
  for (const id of extracted.keys()) out.delete(id);
  return out;
}

function extractForListing(spec: Record<string, unknown> | unknown[]) {
  const format = specFormatOf(spec);
  const report = new ReportCollector();
  const effective = format === "swagger2" ? swagger2ToOpenApi3(spec as Record<string, any>).spec : spec;
  const extracted =
    format === "google-discovery"
      ? extractGoogleDiscoveryOperations(effective as any, report, { type: "none" })
      : extractOpenApi3Operations(effective as Record<string, unknown>, report, { type: "none" });
  return { extracted, report };
}

/**
 * The spec's root server URLs in order (the URLs its operation paths are relative to), with server variables expanded
 * to their defaults. For Google Discovery that is each document's rootUrl.
 */
export function specServerUrls(spec: Record<string, unknown> | unknown[]): string[] {
  const format = specFormatOf(spec);
  if (format === "google-discovery") {
    const docs = Array.isArray(spec) ? spec : Array.isArray((spec as any).apis) ? ((spec as any).apis as unknown[]) : [spec];
    return (
      docs
        .filter(isPlainObject)
        // A Discovery method's path already carries the service path, so operations are relative to rootUrl.
        .map((doc) => (typeof doc.rootUrl === "string" ? doc.rootUrl.replace(/\/+$/, "") : ""))
        .filter((url) => url.length > 0)
    );
  }
  const s = spec as Record<string, unknown>;
  if (format === "swagger2") {
    const host = typeof s.host === "string" ? s.host : "";
    if (!host) return [];
    const basePath = typeof s.basePath === "string" ? s.basePath : "";
    const schemes = Array.isArray(s.schemes) && s.schemes.length > 0 ? s.schemes.map(String) : ["https"];
    return schemes.map((scheme) => `${scheme}://${host}${basePath.startsWith("/") ? "" : "/"}${basePath}`.replace(/\/+$/, ""));
  }
  if (!Array.isArray(s.servers)) return [];
  return s.servers
    .filter((srv): srv is Record<string, unknown> => isPlainObject(srv) && typeof srv.url === "string")
    .map((srv) => expandServerVariables(srv.url as string, isPlainObject(srv.variables) ? srv.variables : undefined).expandedUrl);
}
