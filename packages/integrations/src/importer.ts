import type { ImportReport } from "./report.ts";
import { measureIntegrationTokenMetrics } from "./metrics.ts";
import { computeSpecHash } from "./spec-hash.ts";
import type { ImportIntegrationResult } from "./types.ts";
import { analyzeSpecCore, importIntegrationCore } from "./import-core.ts";
import type { AnalyzeSpecOptions, ImportIntegrationOptions } from "./import-core.ts";

export type { ImportIntegrationOptions } from "./import-core.ts";

/**
 * Converts an OpenAPI 3.x or Google Discovery v1 document + curation config into a validated
 * `IntegrationManifestFile`.
 */
export function importIntegrationSpec(options: ImportIntegrationOptions): ImportIntegrationResult {
  const core = importIntegrationCore({ ...options, specHash: computeSpecHash(options.spec as any) });
  return { ...core, tokenMetrics: measureIntegrationTokenMetrics(core.manifest) };
}

/**
 * Classifies every operation in the spec with no 30-op cap and no curation,
 * for use by the corpus fidelity harness.
 */
export function analyzeSpec(options: AnalyzeSpecOptions): ImportReport {
  return analyzeSpecCore({ ...options, specHash: computeSpecHash(options.spec) });
}

// Stable public surface: every symbol that used to be exported from this file.
export { computeFidelity, escapeJsonPointer, ReportCollector } from "./report.ts";
export type { ImportReport, ImportReportElement, ImportReportEntry, ImportReportStatus } from "./report.ts";
export { CurationAcknowledgeSchema, CurationConfigSchema, CurationOperationOverlaySchema, CurationUpstreamSchema, parseCurationConfig } from "./curation.ts";
export type { CurationAcknowledge, CurationConfig, CurationOperationOverlay, CurationUpstream } from "./curation.ts";
export { default as YAML } from "yaml";
export { canonicalJson, derefObject, parseSpecDocument, sanitizeOperationId, mapSchemaTypeToPortType } from "./util.ts";
export { computeSpecHash } from "./spec-hash.ts";
export type { DerefResult, SchemaTypeMappingResult } from "./util.ts";
export { detectSpecVersion, diffServers, normalizeUrlForCompare } from "./servers.ts";
export type { DetectedSpecVersion } from "./servers.ts";
export { extractSpecSecurity, hasUnsupportedScheme, parseSecurityRequirements, satisfiesRequirement } from "./security.ts";
export { countO200kTokens, measureIntegrationTokenMetrics } from "./metrics.ts";
export type { ImportTokenMetrics } from "./metrics.ts";
export { IMPORTER_VERSION } from "./types.ts";
export type { ImportIntegrationResult, ImportSpecFormat } from "./types.ts";
export { extractOpenApi3Operations } from "./openapi3.ts";
export { extractGoogleDiscoveryOperations } from "./discovery.ts";
export { swagger2ToOpenApi3, translatePointer } from "./swagger2.ts";
export type { Swagger2ConversionResult, Swagger2UnsupportedEntry } from "./swagger2.ts";
