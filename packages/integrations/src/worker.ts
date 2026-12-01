// Story 6.13: the importer's Worker entry (`@tangebricks/integrations/worker`). Studio's import service runs the importer
// in the Worker, so this entry loads neither the tokenizer (`gpt-tokenizer`, about 2.4 MB) nor `node:crypto`: token
// metrics are a CLI concern, and the spec hash comes from WebCrypto (computeSpecHashWeb), which hashes the same bytes as
// the CLI's computeSpecHash. The CLI and the fidelity harness keep using the package's main entry, unchanged.
export { analyzeSpecCore, importIntegrationCore } from "./import-core.ts";
export type { ImportIntegrationCoreResult } from "./import-core.ts";
export { computeSpecHashWeb } from "./spec-hash-web.ts";
export { collectSpecCredentials, redactCredentials, scrubImportedManifest } from "./credential-scrub.ts";
export { ambiguousOperationIds, listSpecOperations, specFormatOf, specServerUrls } from "./spec-operations.ts";
export type { SpecOperationSummary } from "./spec-operations.ts";
export { parseSpecDocument } from "./util.ts";
export { extractSpecSecurity } from "./security.ts";
export type { CurationConfig } from "./curation.ts";
export type { ImportReport, ImportReportEntry, ImportReportStatus } from "./report.ts";
