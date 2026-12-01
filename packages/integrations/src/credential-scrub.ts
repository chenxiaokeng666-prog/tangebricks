import { looksLikeCredentialValue } from "@tangebricks/assembler";
import type { IntegrationManifestFile } from "@tangebricks/assembler";
import { derefObject, isPlainObject } from "./util.ts";

// Story 6.13: an imported spec is untrusted text that may carry a real key: an `example` or `default` on the API key
// header, a token in a server URL, a sample `Authorization` value. None of that may reach a project's state, a proposal,
// an import report or a log. `collectSpecCredentials` finds every such value in the spec; `scrubImportedManifest` and
// `redactCredentials` remove them from what the importer produced.

const REDACTED = "[redacted]";
const MIN_SECRET_LENGTH = 8;

/** Parameter and header names that carry a credential by convention. */
const SENSITIVE_NAME =
  /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|apikey|key|access[-_]?token|token|auth[-_]?token|secret|client[-_]?secret|password|passwd|signature|x-auth-token)$/i;

function isSensitiveName(name: unknown, schemeNames: ReadonlySet<string>): boolean {
  return typeof name === "string" && (SENSITIVE_NAME.test(name) || schemeNames.has(name.toLowerCase()));
}

/** Every string in a value (deeply). */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (isPlainObject(value)) for (const v of Object.values(value)) strings(v, out);
  return out;
}

/** The sample values a parameter, header or schema object carries: example(s), default and every x-* extension. */
function sampleValues(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k === "example" || k === "examples" || k === "default" || k.startsWith("x-")) strings(v, out);
  }
  if (isPlainObject(obj.schema)) out.push(...sampleValues(obj.schema));
  return out;
}

function urlSecrets(raw: string): string[] {
  const out: string[] = [];
  try {
    const url = new URL(raw);
    if (url.username) out.push(decodeURIComponent(url.username));
    if (url.password) out.push(decodeURIComponent(url.password));
    for (const value of url.searchParams.values()) out.push(value);
  } catch {
    // not an absolute URL
  }
  return out;
}

/** Extension keys that carry auth material (`x-api-key`, `x-auth-token`, `x-client-secret`, ...). */
const AUTH_EXTENSION = /^x-.*(?:auth|token|key|secret|credential|password)/i;
/** Keys whose values are structure, never secrets: identifiers, paths, names, titles and summaries. */
const STRUCTURAL_KEYS = new Set(["operationId", "summary", "title", "name", "$ref", "id", "path", "flatPath", "in", "type", "format", "tags"]);

/**
 * Every value in the spec that is, or may be, a credential, read only where credentials live:
 * - a security scheme's example and default (its other extensions only when they look like a key);
 * - the sample values (example, examples, default, x-*) of every parameter or header named like a credential or like a
 *   security scheme's key name, and of `defaultHeaders`;
 * - the values of auth extensions (`x-*auth*`, `x-*token*`, `x-*key*`, ...) that look like a key or token;
 * - userinfo and query values of server URLs (`servers[].url`, Swagger 2.0 `host`, Discovery `rootUrl` / `baseUrl`);
 * - in descriptions and sample values elsewhere, only values in an unmistakable key format (sk_live_..., a JWT, a PEM
 *   key, a `Bearer` value, a key in a URL query): never the opaque-token guess, so ids and dates stay as they are.
 * Structural strings (operationId, paths, names, titles, summaries) are never read as secrets. Values shorter than 8
 * characters are ignored (they cannot be told apart from ordinary text).
 */
export function collectSpecCredentials(spec: Record<string, unknown> | unknown[]): string[] {
  const found = new Set<string>();
  const add = (v: string) => {
    const t = v.trim();
    if (t.length >= MIN_SECRET_LENGTH) found.add(t);
  };
  const root = (isPlainObject(spec) ? spec : { apis: spec }) as Record<string, unknown>;
  const schemeObjects = [
    ...(isPlainObject(root.components) && isPlainObject(root.components.securitySchemes) ? Object.values(root.components.securitySchemes) : []),
    ...(isPlainObject(root.securityDefinitions) ? Object.values(root.securityDefinitions) : []),
  ]
    .filter(isPlainObject)
    .map((s) => derefObject(root, s).target);
  const schemeNames = new Set<string>();
  for (const scheme of schemeObjects) {
    if (typeof scheme.name === "string") schemeNames.add(scheme.name.toLowerCase());
    // A scheme's own example or default is a credential; its other extensions (x-tokenName ...) are names, unless they look like one.
    for (const [k, v] of Object.entries(scheme)) {
      if (k === "example" || k === "default") for (const text of strings(v)) add(text);
      else if (k.startsWith("x-")) for (const text of strings(v)) if (looksLikeCredentialValue(text)) add(text);
    }
  }
  const serverUrl = (raw: unknown) => {
    if (typeof raw === "string") for (const v of urlSecrets(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`)) add(v);
  };

  const visit = (node: unknown, parentKey: string | null) => {
    if (typeof node === "string") {
      if (parentKey !== null && STRUCTURAL_KEYS.has(parentKey)) return;
      if (looksLikeCredentialValue(node, { opaque: false })) add(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parentKey);
      return;
    }
    if (!isPlainObject(node)) return;
    // A parameter or header object (OpenAPI `parameters[]`, `headers{}`, Swagger 2.0 `parameters[]`, Discovery `parameters{}`).
    // (A security scheme object, `type: apiKey`, was read above: its own extensions are names unless they look like keys.)
    if (node.type !== "apiKey" && isSensitiveName(node.name, schemeNames)) for (const v of sampleValues(node)) add(v);
    for (const [key, value] of Object.entries(node)) {
      if ((key === "headers" || key === "parameters") && isPlainObject(value)) {
        for (const [name, header] of Object.entries(value)) {
          if (isPlainObject(header) && isSensitiveName(name, schemeNames)) for (const v of sampleValues(header)) add(v);
        }
      }
      if (key === "defaultHeaders" && isPlainObject(value)) for (const v of strings(value)) add(v);
      // an auth extension may also hold a name (x-tokenName: "id_token"): its values count when they look like a key
      if (AUTH_EXTENSION.test(key)) for (const v of strings(value)) if (looksLikeCredentialValue(v)) add(v);
      if (key === "servers" && Array.isArray(value)) for (const srv of value) if (isPlainObject(srv)) serverUrl(srv.url);
      visit(value, key);
    }
  };
  visit(root, null);
  for (const host of [root.host, root.rootUrl, root.baseUrl]) serverUrl(host);
  return [...found].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

/** A deep copy of `value` with every occurrence of each secret replaced by "[redacted]" in every string value (keys are kept). */
export function redactCredentials<T>(value: T, secrets: readonly string[]): T {
  if (secrets.length === 0) return value;
  const scrub = (text: string) => {
    let out = text;
    for (const secret of secrets) if (out.includes(secret)) out = out.split(secret).join(REDACTED);
    return out;
  };
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") return scrub(node);
    if (Array.isArray(node)) return node.map(walk);
    if (isPlainObject(node)) return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    return node;
  };
  return walk(value) as T;
}

function holdsSecret(value: unknown, secrets: readonly string[]): boolean {
  return strings(value).some((s) => looksLikeCredentialValue(s) || secrets.some((secret) => s.includes(secret)));
}

/**
 * The manifest an import may store: no `defaultHeaders`, auth reduced to the scheme type and the parameter name, no
 * default or enum value on a credential-named parameter or one that holds a secret, and every remaining string scrubbed
 * of the spec's secrets. Throws IMPORT_CREDENTIAL_LEAK if a secret still remains (it never should).
 */
export function scrubImportedManifest(manifest: IntegrationManifestFile, secrets: readonly string[]): IntegrationManifestFile {
  const { defaultHeaders: _dropped, ...rest } = manifest;
  const authName = (manifest.auth.headerName ?? manifest.auth.queryParam ?? "").toLowerCase();
  const sensitive = (name: string, wire?: string) =>
    SENSITIVE_NAME.test(name) ||
    (wire !== undefined && SENSITIVE_NAME.test(wire)) ||
    (authName !== "" && (name.toLowerCase() === authName || wire?.toLowerCase() === authName));
  const cleanValues = <P extends { name: string; wireName?: string; default?: unknown; enum?: unknown[] }>(param: P): P => {
    const out = { ...param };
    if (out.default !== undefined && (sensitive(param.name, param.wireName) || holdsSecret(out.default, secrets))) delete out.default;
    if (out.enum !== undefined && (sensitive(param.name, param.wireName) || holdsSecret(out.enum, secrets))) delete out.enum;
    return out;
  };
  const { headers: _templates, authorizeUrl: _authorize, tokenUrl: _token, ...auth } = manifest.auth;
  const cleaned: IntegrationManifestFile = {
    ...rest,
    auth,
    operations: manifest.operations.map((op) => ({
      ...op,
      ...(op.params ? { params: op.params.map(cleanValues) } : {}),
      ...(op.body?.fields ? { body: { ...op.body, fields: op.body.fields.map(cleanValues) } } : {}),
    })),
  };
  const scrubbed = redactCredentials(cleaned, secrets);
  const text = JSON.stringify(scrubbed);
  if (secrets.some((secret) => text.includes(secret))) throw new Error("IMPORT_CREDENTIAL_LEAK: a credential from the spec is still in the imported manifest");
  return scrubbed;
}
