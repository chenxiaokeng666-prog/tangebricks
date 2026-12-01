import { RESERVED_OUTPUT_PORTS, flattenResponseSchema } from "../response.ts";
import { derefObject, mapSchemaTypeToPortType } from "../util.ts";

export function isObject(v: unknown): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function sanitizeIdentifier(r: string | undefined): string {
  if (typeof r !== "string") return "param";
  const c = r
    .trim()
    .replace(/[^A-Za-z0-9_]/g, "_")
    .replace(/^([0-9])/, "_$1")
    .slice(0, 64);
  return /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(c) ? c : "param";
}

export function dereference(root: any, target: any, depth = 0): any {
  if (!isObject(target)) return {};
  if (typeof target.$ref === "string" && depth < 20) {
    const parts = target.$ref
      .replace(/^#\//, "")
      .split("/")
      .map((p: string) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
    let curr = root;
    for (const p of parts) {
      if (!isObject(curr)) return target;
      curr = curr[p];
    }
    if (isObject(curr)) {
      return dereference(root, { ...curr, ...target, $ref: undefined }, depth + 1);
    }
  }
  return target;
}

/** Story 6.14: the pagination signals the measure detects in a 2xx response. */
export type PaginationSignal = "has_more" | "next_cursor" | "nextPageToken" | "next" | "link";

/**
 * Story 6.14: true only when the imported op's `pagination` models this signal: its style reads the signal and the path
 * it reads is the signal's property. Anything else (no pagination, another style, another path) leaves it unmodelled.
 */
export function paginationModelsSignal(pagination: any, signal: PaginationSignal): boolean {
  if (!isObject(pagination) || typeof pagination.style !== "string") return false;
  const style = pagination.style;
  switch (signal) {
    case "has_more":
      return (
        ((style === "lastItemCursor" || style === "offset") && pagination.hasMorePath === "has_more") ||
        (style === "page" && pagination.nextCursorPath === "has_more")
      );
    case "next_cursor":
      return style === "cursor" && pagination.nextCursorPath === "next_cursor";
    case "nextPageToken":
      return style === "cursor" && pagination.nextCursorPath === "nextPageToken";
    case "next":
      return (
        (style === "bodyNextUrl" && (pagination.nextUrlPath ?? pagination.nextCursorPath ?? "next") === "next") ||
        (style === "cursor" && pagination.nextCursorPath === "next")
      );
    case "link":
      return style === "link";
  }
}

/**
 * Story 6.14: true only when the imported op has at least one typed output port derived from the 2xx schema: a port
 * named after one of the schema's (flattened) properties, never a reserved port (`out`, `status`, `body`, `data`,
 * which carry the envelope, not the property), and typed exactly as that property maps. `any` matches only a property
 * the schema itself leaves mixed (`schemaPortTypes` maps it to `any`). Status/body-only responses are not modelled.
 */
export function hasTypedOutputFromSchema(importedOp: any, schemaProps: ReadonlyMap<string, string>): boolean {
  const outputs: unknown = importedOp?.response?.outputs;
  if (!Array.isArray(outputs)) return false;
  return outputs.some((port: any) => {
    if (!isObject(port) || typeof port.id !== "string" || RESERVED_OUTPUT_PORTS.has(port.id)) return false;
    const expected = schemaProps.get(port.id);
    return expected !== undefined && port.dataType === expected;
  });
}

/**
 * Story 6.14: a 2xx schema's (flattened) property names and the port type each maps to, `any` only for a property
 * `flattenResponseSchema` marks mixed (`x-port-type: any`), exactly as the importer's `mapResponseOutputs` types it.
 */
export function schemaPortTypes(root: any, schema: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of flattenResponseSchema(root, schema).properties) {
    const resolved = derefObject(root, value).target;
    out.set(name, resolved["x-port-type"] === "any" ? "any" : mapSchemaTypeToPortType(resolved).dataType);
  }
  return out;
}

/** Story 6.14: true only when the imported op keeps `wireName` = the spec's original name for this param location. */
export function paramKeepsWireName(importedOp: any, original: string, location: string): boolean {
  const params: unknown = importedOp?.params;
  return Array.isArray(params) && params.some((p: any) => isObject(p) && p.in === location && p.wireName === original);
}

/** Story 6.14: true only when the imported body sends this property under its original name. */
export function bodyKeepsWireName(importedOp: any, original: string): boolean {
  const body = importedOp?.body;
  if (!isObject(body)) return false;
  if (Array.isArray(body.fields)) return body.fields.some((f: any) => isObject(f) && f.wireName === original);
  return isObject(body.root?.schema?.properties) && Object.hasOwn(body.root.schema.properties, original);
}
