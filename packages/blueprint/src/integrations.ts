import { z } from "zod";
import { IntegrationManifestSchema, looksLikeCredentialValue, projectIntegrationToNodes, withProjectIntegrations } from "@tangebricks/assembler";
import type { Catalog, IntegrationManifestFile } from "@tangebricks/assembler";
import { catalogNodeToBrickManifest } from "@tangebricks/sdk";
import type { BrickManifest, Registry } from "@tangebricks/sdk";

// Story 6.13: integrations a builder imported into this project from an API spec. Each is stored in the project's own
// state (never in the shipped catalog) as the strict-mode manifest the importer produced, the spec's hash and where the
// spec came from (the spec itself is not kept), plus the losses the approving human acknowledged. Credentials are never
// stored: auth is the scheme type and parameter name only.

/** At most this many imported integrations per project. */
export const PROJECT_INTEGRATIONS_MAX = 10;
/** At most this many bytes (UTF-8 JSON) per imported integration record. */
const PROJECT_INTEGRATION_MAX_BYTES = 128 * 1024;
/**
 * The state is one stored row (about 2 MB), so the large content it may hold, static assets (story 3.1) and imported
 * integrations together, shares one budget: 1 MiB.
 */
const STUDIO_STATE_CONTENT_MAX_BYTES = 1024 * 1024;

/** An imported integration's app id: a lowercase slug, the `<app>` in `int:<app>.<operationId>`. */
export const IMPORTED_APP_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

const ProjectIntegrationAcknowledgementSchema = z.strictObject({
  op: z.string().max(64).nullable(),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
  pointer: z.string().max(512),
  status: z.enum(["approximated", "unsupported"]),
});
export type ProjectIntegrationAcknowledgement = z.infer<typeof ProjectIntegrationAcknowledgementSchema>;

const ProjectIntegrationSourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("url"), url: z.string().url().startsWith("https://").max(2048) }),
  z.strictObject({ kind: z.literal("upload"), filename: z.string().max(200).optional() }),
]);

export const ProjectIntegrationSchema = z.strictObject({
  manifest: IntegrationManifestSchema,
  specHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  source: ProjectIntegrationSourceSchema,
  /** Every approximated or unsupported entry of the selected operations: what the approving human acknowledged. */
  acknowledged: z.array(ProjectIntegrationAcknowledgementSchema).max(500),
  /** Who approved it: stamped by Studio when the change is applied by (or accepted on behalf of) a human. */
  acknowledgedBy: z.string().max(200).optional(),
});
export type ProjectIntegration = z.infer<typeof ProjectIntegrationSchema>;

export const ProjectIntegrationsSchema = z.record(z.string().regex(IMPORTED_APP_PATTERN), ProjectIntegrationSchema);

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** Why the project's imported integrations do not fit, or null. Assets count toward the same content budget. */
export function projectIntegrationsProblem(
  integrations: Readonly<Record<string, ProjectIntegration>> | undefined,
  assets?: Readonly<Record<string, string>>,
): { code: "INTEGRATION_LIMIT" | "INTEGRATION_TOO_LARGE" | "STATE_BUDGET_EXCEEDED"; message: string } | null {
  const entries = Object.entries(integrations ?? {});
  if (entries.length > PROJECT_INTEGRATIONS_MAX)
    return { code: "INTEGRATION_LIMIT", message: `${entries.length} imported integrations is more than the ${PROJECT_INTEGRATIONS_MAX} a project holds` };
  let total = 0;
  for (const [app, record] of entries) {
    const size = byteLength(record);
    if (size > PROJECT_INTEGRATION_MAX_BYTES)
      return {
        code: "INTEGRATION_TOO_LARGE",
        message: `imported integration "${app}" is ${size} bytes, more than the ${PROJECT_INTEGRATION_MAX_BYTES} bytes (128 KiB) one import may take; select fewer operations`,
      };
    total += size;
  }
  const encoder = new TextEncoder();
  for (const text of Object.values(assets ?? {})) total += encoder.encode(text).byteLength;
  if (total > STUDIO_STATE_CONTENT_MAX_BYTES)
    return {
      code: "STATE_BUDGET_EXCEEDED",
      message: `imported integrations and static assets total ${total} bytes, more than the ${STUDIO_STATE_CONTENT_MAX_BYTES} bytes (1 MiB) a Studio project holds`,
    };
  return null;
}

/** The manifests of a project's imported integrations, by app. */
export function projectIntegrationManifestsOf(integrations: Readonly<Record<string, ProjectIntegration>> | undefined): Record<string, IntegrationManifestFile> {
  return Object.fromEntries(Object.entries(integrations ?? {}).map(([app, record]) => [app, record.manifest]));
}

/** The catalog for this state: the shipped one plus the project's imported integrations (the catalog itself when none). */
export function catalogForState(catalog: Catalog, state: { integrations?: Readonly<Record<string, ProjectIntegration>> }): Catalog {
  return withProjectIntegrations(catalog, projectIntegrationManifestsOf(state.integrations));
}

/**
 * A node registry extended with the project's imported integration nodes (the registry itself when there are none). The
 * result is layered over the given registry, so a registry with its own lookup rules (Studio's) keeps them.
 */
export function registryForState(registry: Registry, state: { integrations?: Readonly<Record<string, ProjectIntegration>> }): Registry {
  const extra = new Map<string, BrickManifest>();
  for (const record of Object.values(state.integrations ?? {})) {
    for (const node of projectIntegrationToNodes(record.manifest)) {
      if (!registry.has(node.type) && !extra.has(node.type)) extra.set(node.type, catalogNodeToBrickManifest(node));
    }
  }
  if (extra.size === 0) return registry;
  // Iteration sees both; lookups ask the extra nodes first, then the given registry with whatever rules it has.
  const all = new Map<string, BrickManifest>([...registry, ...extra]);
  const layered: Registry = {
    get: (type: string) => extra.get(type) ?? registry.get(type),
    has: (type: string) => extra.has(type) || registry.has(type),
    size: all.size,
    entries: () => all.entries(),
    keys: () => all.keys(),
    values: () => all.values(),
    forEach: (cb, thisArg) => all.forEach((v, k) => cb.call(thisArg, v, k, layered)),
    [Symbol.iterator]: () => all[Symbol.iterator](),
  };
  return layered;
}

/**
 * Where an imported manifest still carries something that could be a credential: default headers, header templates,
 * OAuth endpoints, or a parameter default or enum value that looks like a key or token. Empty when it is clean.
 */
export function manifestCredentialProblems(manifest: IntegrationManifestFile): string[] {
  const problems: string[] = [];
  if (manifest.defaultHeaders && Object.keys(manifest.defaultHeaders).length > 0) problems.push("defaultHeaders");
  if (manifest.auth.headers) problems.push("auth.headers");
  if (manifest.auth.authorizeUrl) problems.push("auth.authorizeUrl");
  if (manifest.auth.tokenUrl) problems.push("auth.tokenUrl");
  const strings = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.flatMap(strings)
        : value && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
  for (const op of manifest.operations) {
    for (const [kind, list] of [
      ["params", op.params ?? []],
      ["body", op.body?.fields ?? []],
    ] as const) {
      for (const field of list) {
        const values = field as { default?: unknown; enum?: unknown; schema?: unknown };
        if ([...strings(values.default), ...strings(values.enum), ...strings(values.schema)].some((v) => looksLikeCredentialValue(v)))
          problems.push(`operations.${op.operationId}.${kind}.${field.name}`);
      }
    }
  }
  return problems;
}
