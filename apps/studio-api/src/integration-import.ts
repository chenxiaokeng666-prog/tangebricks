// Story 6.13: import your own API. A builder (in Studio) or an agent (the MCP import_api tool) gives a spec, OpenAPI 3.x,
// Swagger 2.0 or Google Discovery, by https URL or as an uploaded file. Both surfaces call `previewIntegrationImport`
// and `buildIntegrationImportOp` here, so the same spec yields the same report JSON (specHash included).
//
// - The URL is fetched only through the sdk's public-URL egress guard (https only, public addresses only, every redirect
//   re-checked), with a timeout and a streamed 2 MiB cap; a refused URL is refused before any request is made to it.
// - An upload is read with the same cap while the request body streams, before it is parsed.
// - The curation is generated, never taken from the spec: the app id is the builder's, the base URL is the spec's first
//   https server (or the builder's override), allowedHosts is that host only, auth is the scheme type only.
// - The preview runs the importer in lenient mode; the stored manifest is the strict-mode import of the same spec and
//   selection with every approximated or unsupported entry acknowledged.
// - Credentials found in the spec (sample values on key headers and parameters, server URL secrets, anything shaped like
//   a key) are scrubbed from the report and the manifest; the spec itself is never stored or logged.
import { EgressForbiddenError, assertPublicUrl, createPublicUrlFetch } from "@tangebricks/sdk";
import type { HostResolver } from "@tangebricks/sdk";
import { looksLikeCredentialValue } from "@tangebricks/assembler";
import type { Catalog, IntegrationAuthDefinition } from "@tangebricks/assembler";
import { IMPORTED_APP_PATTERN } from "@tangebricks/blueprint";
import type { ProjectIntegration, ProjectIntegrationAcknowledgement } from "@tangebricks/blueprint";
import {
  analyzeSpecCore,
  collectSpecCredentials,
  computeSpecHashWeb,
  extractSpecSecurity,
  ambiguousOperationIds,
  importIntegrationCore,
  listSpecOperations,
  parseSpecDocument,
  redactCredentials,
  scrubImportedManifest,
  specFormatOf,
  specServerUrls,
} from "@tangebricks/integrations/worker";
import type { CurationConfig, ImportReport, ImportReportEntry } from "@tangebricks/integrations/worker";

/** The largest spec an import reads: 2 MiB. */
export const IMPORT_SPEC_MAX_BYTES = 2 * 1024 * 1024;
/** The largest JSON request body the import routes read (a spec URL and options; an uploaded spec is sent raw). */
export const IMPORT_JSON_MAX_BYTES = 64 * 1024;

/** A spec URL as the audit log may keep it: origin and path, no userinfo, and the query's parameter names only. */
export function auditSpecUrl(raw: string): string {
  try {
    const url = new URL(raw);
    const names = [...new Set(url.searchParams.keys())];
    return `${url.protocol}//${url.host}${url.pathname}${names.length > 0 ? `?${names.map((n) => `${n}=…`).join("&")}` : ""}`;
  } catch {
    return "<invalid url>";
  }
}
/** At most this many operations per imported integration (the manifest's own cap). */
const IMPORT_MAX_OPERATIONS = 30;
const SPEC_FETCH_TIMEOUT_MS = 10_000;
const SPEC_MAX_REDIRECTS = 3;

export type ImportErrorCode =
  | "IMPORT_URL_INVALID"
  | "IMPORT_URL_NOT_HTTPS"
  | "IMPORT_URL_CREDENTIALS"
  | "IMPORT_URL_FORBIDDEN"
  | "IMPORT_SPEC_UNAVAILABLE"
  | "IMPORT_SPEC_TIMEOUT"
  | "IMPORT_SPEC_TOO_LARGE"
  | "IMPORT_SPEC_INVALID"
  | "IMPORT_APP_INVALID"
  | "INTEGRATION_APP_EXISTS"
  | "IMPORT_NO_HTTPS_SERVER"
  | "IMPORT_BASEURL_INVALID"
  | "IMPORT_NO_OPERATIONS"
  | "IMPORT_TOO_MANY_OPERATIONS"
  | "IMPORT_UNKNOWN_OPERATION"
  | "IMPORT_AMBIGUOUS_OPERATION"
  | "IMPORT_BLOCKING_OPERATION"
  | "IMPORT_SPEC_CHANGED"
  | "IMPORT_FAILED";

export class IntegrationImportError extends Error {
  readonly code: ImportErrorCode;
  readonly status: 400 | 403 | 409 | 413 | 422 | 502 | 504;
  readonly details?: Record<string, unknown>;
  constructor(code: ImportErrorCode, message: string, status: 400 | 403 | 409 | 413 | 422 | 502 | 504, details?: Record<string, unknown>) {
    super(message);
    this.name = "IntegrationImportError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

export interface SpecFetchDeps {
  /** How the request leaves Studio. Default: the global fetch. Tests pass a stub. */
  fetch?: (request: Request) => Promise<Response>;
  /** Host resolver for the egress guard. Default: the sdk's DNS-over-HTTPS resolver. Tests inject one to stay offline. */
  resolveHost?: HostResolver | null;
  timeoutMs?: number;
}

/** Reads a body with a byte cap: refused on a declared length over the cap, and while streaming the moment it is passed. */
export async function readCappedText(body: { headers: Headers; body: ReadableStream<Uint8Array> | null }, maxBytes: number): Promise<string | null> {
  const declared = Number(body.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await body.body?.cancel().catch(() => {});
    return null;
  }
  if (!body.body) return "";
  const reader = body.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

const tooLarge = () =>
  new IntegrationImportError("IMPORT_SPEC_TOO_LARGE", `the spec is larger than ${IMPORT_SPEC_MAX_BYTES} bytes (2 MiB); trim it or import fewer paths`, 413);

/** Checks a spec URL without fetching it: https, no embedded credentials, no secret in its query, a public host. */
async function checkSpecUrl(raw: string, resolveHost?: HostResolver | null): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new IntegrationImportError("IMPORT_URL_INVALID", "the spec URL is not a valid absolute URL", 400);
  }
  if (url.protocol !== "https:") throw new IntegrationImportError("IMPORT_URL_NOT_HTTPS", "the spec URL must use https://", 400);
  if (url.username || url.password) throw new IntegrationImportError("IMPORT_URL_CREDENTIALS", "the spec URL must not carry a username or password", 400);
  if ([...url.searchParams.values()].some((v) => looksLikeCredentialValue(v)) || looksLikeCredentialValue(url.href))
    throw new IntegrationImportError("IMPORT_URL_CREDENTIALS", "the spec URL must not carry a key or token in its query", 400);
  try {
    await assertPublicUrl(url, resolveHost);
  } catch (error) {
    if (error instanceof EgressForbiddenError)
      throw new IntegrationImportError(
        "IMPORT_URL_FORBIDDEN",
        "the spec URL is not a public https address (private, loopback, link-local and metadata hosts are refused)",
        400,
        {
          egress: error.code,
        },
      );
    throw error;
  }
  return url;
}

/** GETs a spec through the egress guard (https on every hop), within the timeout and the 2 MiB cap. */
async function fetchSpecText(raw: string, deps: SpecFetchDeps = {}): Promise<string> {
  const url = await checkSpecUrl(raw, deps.resolveHost);
  const timeoutMs = deps.timeoutMs ?? SPEC_FETCH_TIMEOUT_MS;
  const base = deps.fetch ?? ((request: Request) => fetch(request));
  const httpsOnly = (target: string, init?: RequestInit) => {
    if (new URL(target).protocol !== "https:") throw new EgressForbiddenError("EGRESS_FORBIDDEN", "only https is followed");
    return base(new Request(target, init));
  };
  const guarded = createPublicUrlFetch(httpsOnly, { resolveHost: deps.resolveHost, timeoutMs, maxRedirects: SPEC_MAX_REDIRECTS });
  // The guard's own timeout ends when headers arrive; this one also covers reading the body.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("IMPORT_SPEC_TIMEOUT")), timeoutMs);
  try {
    const response = await guarded(url.href, {
      method: "GET",
      headers: { accept: "application/json, application/yaml, text/yaml, text/plain;q=0.8, */*;q=0.5" },
      signal: controller.signal,
    });
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      throw new IntegrationImportError("IMPORT_SPEC_UNAVAILABLE", `the spec URL answered HTTP ${response.status}`, 502);
    }
    const text = await readCappedText(response, IMPORT_SPEC_MAX_BYTES);
    if (text === null) throw tooLarge();
    return text;
  } catch (error) {
    if (error instanceof IntegrationImportError) throw error;
    if (error instanceof EgressForbiddenError) {
      if (error.code === "EGRESS_TIMEOUT") throw new IntegrationImportError("IMPORT_SPEC_TIMEOUT", `the spec URL did not answer within ${timeoutMs} ms`, 504);
      throw new IntegrationImportError("IMPORT_URL_FORBIDDEN", "the spec URL (or a redirect) is not a public https address", 400, { egress: error.code });
    }
    if (controller.signal.aborted) throw new IntegrationImportError("IMPORT_SPEC_TIMEOUT", `the spec URL did not answer within ${timeoutMs} ms`, 504);
    throw new IntegrationImportError("IMPORT_SPEC_UNAVAILABLE", "the spec URL could not be fetched", 502);
  } finally {
    clearTimeout(timer);
  }
}

type ImportSource = { kind: "url"; url: string } | { kind: "upload"; filename?: string; text: string };

export interface ImportRequest {
  app: string;
  source: ImportSource;
  /** Overrides the spec's first https server. */
  baseUrl?: string;
  /** The operations to import (1 to 30); default: the first 30 in the importer's stable order. */
  operations?: string[];
}

export interface ImportContext {
  catalog: Catalog;
  /** The project's imported integrations, by app. */
  projectApps: readonly string[];
  fetchDeps?: SpecFetchDeps;
}

interface ImportOperationRow {
  operationId: string;
  method: string;
  path: string;
  label: string;
  selected: boolean;
  /** True when the importer marks the operation as one the runtime cannot run faithfully. */
  blocking: boolean;
  /** Approximated or unsupported entries for the operation (the full spec's analysis). */
  losses: number;
}

export interface ImportPreview {
  app: string;
  format: string;
  specHash: string;
  source: { kind: "url"; url: string } | { kind: "upload"; filename?: string };
  baseUrl: string;
  allowedHosts: string[];
  authType: string;
  operations: ImportOperationRow[];
  selection: string[];
  cap: { max: number; total: number; capped: boolean; reason: string | null };
  /** The lenient import of the selection: mapped, normalized, curated, approximated and unsupported entries. */
  report: ImportReport;
  /** Selected operations with a blocking entry; an approval is refused while this is not empty. */
  blockingOperations: string[];
  /** Every approximated or unsupported entry of the selection: what the approving human acknowledges. */
  acknowledgements: ProjectIntegrationAcknowledgement[];
}

interface PreparedImport {
  preview: ImportPreview;
  spec: Record<string, unknown> | unknown[];
  curation: CurationConfig;
  secrets: string[];
  /** The selection's losses as the importer reported them (before redaction), for the strict import's acknowledgements. */
  losses: ImportReportEntry[];
}

const truncate = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

function authFromSpec(spec: Record<string, unknown> | unknown[], format: string): IntegrationAuthDefinition {
  if (format === "google-discovery") return { type: "oauth2" };
  const { schemes, requirements } = extractSpecSecurity(spec as Record<string, unknown>);
  const firstRequired = requirements.find((req) => req.length > 0)?.[0]?.scheme;
  const scheme = (firstRequired ? schemes[firstRequired] : undefined) ?? Object.values(schemes)[0];
  if (!scheme) return { type: "none" };
  // The scheme type and the parameter name only: no value, no URL.
  if (scheme.type === "apiKey" && typeof scheme.name === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(scheme.name)) {
    if (scheme.in === "query") return { type: "apiKey", in: "query", queryParam: scheme.name };
    if (scheme.in === "header") return { type: "apiKey", in: "header", headerName: scheme.name };
  }
  if (scheme.type === "http" && scheme.scheme === "basic") return { type: "basic" };
  if (scheme.type === "http" && scheme.scheme === "bearer") return { type: "oauth2" };
  if (scheme.type === "oauth2" || scheme.type === "openIdConnect") return { type: "oauth2" };
  return { type: "none" };
}

function pickBaseUrl(spec: Record<string, unknown> | unknown[], override: string | undefined): URL {
  const usable = (raw: string): URL | null => {
    try {
      const url = new URL(raw);
      if (url.protocol !== "https:" || url.username || url.password || url.search) return null;
      return url;
    } catch {
      return null;
    }
  };
  if (override !== undefined) {
    const url = usable(override);
    if (!url) throw new IntegrationImportError("IMPORT_BASEURL_INVALID", "the base URL must be an absolute https:// URL with no credentials and no query", 422);
    return url;
  }
  for (const raw of specServerUrls(spec)) {
    const url = usable(raw);
    if (url) return url;
  }
  throw new IntegrationImportError("IMPORT_NO_HTTPS_SERVER", "the spec names no https server without credentials; give a base URL", 422);
}

function checkApp(app: string, ctx: ImportContext): void {
  if (!IMPORTED_APP_PATTERN.test(app))
    throw new IntegrationImportError("IMPORT_APP_INVALID", "the app id must be a lowercase slug of 2-40 characters: a letter, then letters, digits or -", 422);
  const taken = Boolean(ctx.catalog.integrations?.[app] || ctx.catalog.nodePacks?.[app] || ctx.catalog.bricks[app]) || ctx.projectApps.includes(app);
  if (taken) throw new IntegrationImportError("INTEGRATION_APP_EXISTS", `"${app}" is already a catalog integration, a brick or an import in this project`, 409);
}

const lossOf = (e: ImportReportEntry) => e.status === "approximated" || e.status === "unsupported";

async function prepare(request: ImportRequest, ctx: ImportContext): Promise<PreparedImport> {
  checkApp(request.app, ctx);
  let text: string;
  if (request.source.kind === "url") {
    text = await fetchSpecText(request.source.url, ctx.fetchDeps);
  } else {
    text = request.source.text;
    if (new TextEncoder().encode(text).byteLength > IMPORT_SPEC_MAX_BYTES) throw tooLarge();
  }

  let spec: Record<string, unknown> | unknown[];
  let format: ReturnType<typeof specFormatOf>;
  try {
    spec = parseSpecDocument(text);
    format = specFormatOf(spec);
  } catch (error) {
    throw new IntegrationImportError("IMPORT_SPEC_INVALID", importerMessage(error), 422);
  }
  const secrets = collectSpecCredentials(spec);
  const specHash = await computeSpecHashWeb(text);

  let all: ReturnType<typeof listSpecOperations>;
  try {
    all = listSpecOperations(spec);
  } catch (error) {
    throw new IntegrationImportError("IMPORT_SPEC_INVALID", importerMessage(error), 422);
  }
  if (all.length === 0) throw new IntegrationImportError("IMPORT_NO_OPERATIONS", "the spec defines no operation the importer can read", 422);

  const known = new Set(all.map((o) => o.operationId));
  const requested = request.operations ? [...new Set(request.operations)] : null;
  if (requested) {
    if (requested.length === 0) throw new IntegrationImportError("IMPORT_NO_OPERATIONS", "select at least one operation", 422);
    if (requested.length > IMPORT_MAX_OPERATIONS)
      throw new IntegrationImportError(
        "IMPORT_TOO_MANY_OPERATIONS",
        `select at most ${IMPORT_MAX_OPERATIONS} operations (one import holds at most ${IMPORT_MAX_OPERATIONS})`,
        422,
      );
    const unknown = requested.filter((id) => !known.has(id));
    // Story 6.14: a collision group's shared base id names several operations; say which, as the importer does.
    if (unknown.length > 0) {
      const ambiguous = ambiguousOperationIds(spec);
      const hit = unknown.find((id) => ambiguous.has(id));
      if (hit !== undefined) {
        const candidates = ambiguous.get(hit)!;
        throw new IntegrationImportError("IMPORT_AMBIGUOUS_OPERATION", `operation "${hit}" is ambiguous; choose one of ${candidates.join(", ")}`, 422, {
          operation: hit,
          candidates,
        });
      }
    }
    if (unknown.length > 0)
      throw new IntegrationImportError("IMPORT_UNKNOWN_OPERATION", `the spec has no operation ${unknown.slice(0, 5).join(", ")}`, 422, {
        operations: unknown.slice(0, 20),
      });
  }
  // The selection keeps the importer's stable order whatever order it was given in.
  const selection = requested
    ? all.map((o) => o.operationId).filter((id) => requested.includes(id))
    : all.slice(0, IMPORT_MAX_OPERATIONS).map((o) => o.operationId);

  const baseUrl = pickBaseUrl(spec, request.baseUrl);
  const auth = authFromSpec(spec, format);
  const info = !Array.isArray(spec) && typeof spec.info === "object" && spec.info !== null ? (spec.info as Record<string, unknown>) : {};
  const rawTitle =
    typeof info.title === "string"
      ? info.title
      : typeof (spec as Record<string, unknown>).title === "string"
        ? String((spec as Record<string, unknown>).title)
        : request.app;
  const title = redactCredentials(rawTitle, secrets).trim() || request.app;
  const version = typeof info.version === "string" && /^\d+\.\d+\.\d+$/.test(info.version) ? info.version : "1.0.0";
  const curation: CurationConfig = {
    app: request.app,
    version,
    format,
    specProvenance: "upstream",
    ui: {
      displayName: truncate(title, 80),
      category: "developer",
      summary: truncate(`Imported from ${baseUrl.hostname}`, 200),
      maturity: "experimental",
      maturityReason: "Imported by a builder from an API spec; not reviewed by the catalog",
    },
    auth,
    baseUrl: baseUrl.href.replace(/\/+$/, ""),
    allowedHosts: [baseUrl.hostname],
    includeOperations: selection,
  };

  let analysis: ImportReport;
  let lenient: ReturnType<typeof importIntegrationCore>;
  try {
    const { includeOperations: _all, ...forAnalysis } = curation;
    analysis = analyzeSpecCore({ spec, format, appName: request.app, curation: forAnalysis, specHash });
    lenient = importIntegrationCore({ spec, curation, mode: "lenient", specHash });
  } catch (error) {
    throw new IntegrationImportError("IMPORT_FAILED", importerMessage(error), 422);
  }

  const report = redactCredentials(lenient.report, secrets);
  const selectedSet = new Set(selection);
  const blockingByOp = new Set(analysis.entries.filter((e) => e.blocking && e.op !== null).map((e) => e.op as string));
  const docBlocking = report.entries.some((e) => e.blocking && e.op === null);
  const lossesByOp = new Map<string, number>();
  for (const e of analysis.entries) if (e.op !== null && lossOf(e)) lossesByOp.set(e.op, (lossesByOp.get(e.op) ?? 0) + 1);
  const selectedBlocking = new Set(report.entries.filter((e) => e.blocking && e.op !== null && selectedSet.has(e.op)).map((e) => e.op as string));

  const preview: ImportPreview = {
    app: request.app,
    format,
    specHash,
    source:
      request.source.kind === "url"
        ? { kind: "url", url: request.source.url }
        : { kind: "upload", ...(request.source.filename ? { filename: request.source.filename } : {}) },
    baseUrl: curation.baseUrl,
    allowedHosts: curation.allowedHosts,
    authType: auth.type,
    operations: all.map((o) => ({
      operationId: o.operationId,
      method: o.method,
      path: redactCredentials(o.path, secrets),
      label: redactCredentials(o.label, secrets),
      selected: selectedSet.has(o.operationId),
      blocking: blockingByOp.has(o.operationId) || selectedBlocking.has(o.operationId),
      losses: lossesByOp.get(o.operationId) ?? 0,
    })),
    selection,
    cap: {
      max: IMPORT_MAX_OPERATIONS,
      total: all.length,
      capped: all.length > IMPORT_MAX_OPERATIONS,
      reason:
        all.length > IMPORT_MAX_OPERATIONS
          ? `The spec has ${all.length} operations; one import holds at most ${IMPORT_MAX_OPERATIONS}, so the first ${IMPORT_MAX_OPERATIONS} are selected. Choose the ones you need.`
          : null,
    },
    report,
    blockingOperations: [...selectedBlocking, ...(docBlocking ? ["<document>"] : [])],
    acknowledgements: report.entries
      .filter(lossOf)
      .map((e) => ({ op: e.op, code: e.code, pointer: e.pointer, status: e.status as "approximated" | "unsupported" })),
  };
  assertNoSecret(preview, secrets);
  return { preview, spec, curation, secrets, losses: lenient.report.entries.filter(lossOf) };
}

function importerMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // The importer's messages start with their code; keep the first line only (it never quotes spec values at length).
  return truncate(message.split("\n")[0] ?? message, 300);
}

function assertNoSecret(value: unknown, secrets: readonly string[]): void {
  const text = JSON.stringify(value);
  if (secrets.some((secret) => text.includes(secret)))
    throw new IntegrationImportError("IMPORT_FAILED", "the import could not remove a credential found in the spec", 422);
}

/** The preview both surfaces show: same spec, same request, same JSON. */
export async function previewIntegrationImport(request: ImportRequest, ctx: ImportContext): Promise<ImportPreview> {
  return (await prepare(request, ctx)).preview;
}

/**
 * The `set_integration` op for an approved import: the strict-mode import of the same spec and selection, every
 * approximated or unsupported entry acknowledged, credentials scrubbed. Refused while a selected operation is blocking,
 * or when `expectedSpecHash` is given and the spec changed since it was previewed.
 */
export async function buildIntegrationImportOp(
  request: ImportRequest & { expectedSpecHash?: string },
  ctx: ImportContext,
): Promise<{ op: { opId: string; type: "set_integration"; app: string; integration: ProjectIntegration }; preview: ImportPreview }> {
  const { preview, spec, curation, secrets, losses } = await prepare(request, ctx);
  if (request.expectedSpecHash !== undefined && request.expectedSpecHash !== preview.specHash)
    throw new IntegrationImportError("IMPORT_SPEC_CHANGED", "the spec changed since it was previewed; preview it again", 409, { specHash: preview.specHash });
  if (preview.blockingOperations.length > 0)
    throw new IntegrationImportError(
      "IMPORT_BLOCKING_OPERATION",
      `operation(s) ${preview.blockingOperations.join(", ")} cannot run faithfully; deselect them`,
      422,
      { operations: preview.blockingOperations },
    );
  let strict: ReturnType<typeof importIntegrationCore>;
  try {
    strict = importIntegrationCore({
      spec,
      curation: {
        ...curation,
        acknowledge: losses.map((a) => ({
          op: a.op ?? "*",
          code: a.code,
          pointer: a.pointer,
          reason: "Acknowledged by the approving human in the import review",
        })),
      },
      mode: "strict",
      specHash: preview.specHash,
    });
  } catch (error) {
    throw new IntegrationImportError("IMPORT_FAILED", importerMessage(error), 422);
  }
  let manifest;
  try {
    manifest = scrubImportedManifest(strict.manifest, secrets);
  } catch (error) {
    throw new IntegrationImportError("IMPORT_FAILED", importerMessage(error), 422);
  }
  const integration: ProjectIntegration = {
    manifest,
    specHash: preview.specHash,
    source: preview.source,
    acknowledged: preview.acknowledgements,
  };
  assertNoSecret(integration, secrets);
  // Unique per proposal: Studio treats a repeated opId as a retry, so a re-import of the same spec after a removal must
  // not reuse the earlier import's id.
  const opId = `import-api:${request.app}:${preview.specHash.slice(7, 19)}:${crypto.randomUUID().slice(0, 8)}`;
  return { op: { opId, type: "set_integration", app: request.app, integration }, preview };
}
