// Static assets for a deployed Worker (story 3.1): a project's public/ folder, uploaded with Cloudflare's direct-upload API
// for Workers static assets (https://developers.cloudflare.com/workers/static-assets/direct-upload/):
//
//   1. POST /accounts/{id}/workers/scripts/{script}/assets-upload-session  {manifest: {"/path": {hash, size}}}
//      -> {jwt, buckets: [[hash, ...], ...]}. Every file the version needs is listed, changed or not; Cloudflare answers with
//      the hashes it does not already hold, grouped in buckets. No buckets: the jwt is already the completion token.
//   2. POST /accounts/{id}/workers/assets/upload?base64=true, authorised with that jwt (not the API token), one multipart
//      form per bucket: each part named by its hash, the file's contents base64-encoded, the part's content type the one the
//      file is served with. The answer to the last bucket (HTTP 201) carries the completion jwt.
//   3. The script (or version) upload's metadata carries {assets: {jwt: <completion>, config}} and an `assets` binding.
//
// The assets belong to the script version they were uploaded with: the ledger records nothing for them, deleting the
// script removes them, and a rollback (which re-deploys an older version) brings that version's assets back.
//
// Runs in Node and in workerd: no Node import, hashing through crypto.subtle.

/** One file of the project's public/ folder. `path` is the served path, starting with "/". */
export interface AssetFile {
  path: string;
  content: Uint8Array;
  /** The type the file is served with; derived from its extension when absent. */
  contentType?: string;
}

/** Cloudflare's per-file limit for Workers static assets. */
export const MAX_ASSET_FILE_BYTES = 25 * 1024 * 1024;
/** This tool's own caps on one deploy's assets (well inside Cloudflare's, which vary by plan). */
export const MAX_ASSETS_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_ASSET_COUNT = 1_000;
/** The binding the assets are reachable under from the Worker's code. */
export const ASSETS_BINDING = "ASSETS";
/**
 * How the assets are served: `/` and `/about` find index.html and about.html. `run_worker_first`: every request reaches the
 * Worker first, whose gate serves the assets through the ASSETS binding with the security headers added (Cloudflare's
 * `_headers` does not apply to responses a Worker returns) and keeps /__px, /poc and /readyz behind the key.
 */
export const ASSETS_CONFIG = { html_handling: "auto-trailing-slash", not_found_handling: "none", run_worker_first: true } as const;

/**
 * Served paths an asset may not take: Cloudflare serves a matching asset before the Worker runs, so an asset there would
 * shadow the project's API, its probes, or the deploy's own gated routes.
 */
const RESERVED_ASSET_PREFIXES: readonly string[] = ["/api", "/__px", "/poc", "/healthz", "/readyz", "/demo", "/openapi.json", "/mcp"];

/** An asset set this tool refuses before anything is uploaded (too large, too many, a bad or reserved path). */
export class AssetsRefusedError extends Error {
  readonly code = "ASSETS_REFUSED" as const;
  constructor(message: string) {
    super(message);
    this.name = "AssetsRefusedError";
  }
}

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
};

const extensionOf = (path: string) => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
};

/** The type a file is served with, from its extension; "application/null" (Cloudflare: set no content type) when unknown. */
export function contentTypeFor(path: string): string {
  return CONTENT_TYPES[extensionOf(path)] ?? "application/null";
}

const SAFE_PATH = /^\/[A-Za-z0-9._~@+-]+(?:\/[A-Za-z0-9._~@+-]+)*$/;

/** Why a served path is refused, or null when it is fine. */
export function assetPathProblem(path: string): string | null {
  if (!SAFE_PATH.test(path)) return `asset path "${path}" must start with "/" and use only letters, digits and . _ ~ @ + - between single slashes`;
  if (path.split("/").some((segment) => segment === "." || segment === "..")) return `asset path "${path}" may not contain "." or ".." segments`;
  if (path.split("/").some((segment) => segment.startsWith("."))) return `asset path "${path}" may not contain a hidden (dot) file or folder`;
  const lower = path.toLowerCase();
  for (const reserved of RESERVED_ASSET_PREFIXES) {
    if (lower === reserved || lower.startsWith(`${reserved}/`) || lower.startsWith(`${reserved}.`))
      return `asset path "${path}" is reserved: ${reserved} is served by the Worker, and an asset there would shadow it`;
  }
  return null;
}

/** Checks one deploy's assets against the path rules and the size and count caps; throws AssetsRefusedError. */
export function checkAssets(files: readonly AssetFile[]): void {
  if (files.length > MAX_ASSET_COUNT) throw new AssetsRefusedError(`${files.length} assets is more than the ${MAX_ASSET_COUNT} this tool uploads`);
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    const problem = assetPathProblem(file.path);
    if (problem) throw new AssetsRefusedError(problem);
    if (seen.has(file.path)) throw new AssetsRefusedError(`asset path "${file.path}" is listed twice`);
    seen.add(file.path);
    if (file.content.byteLength > MAX_ASSET_FILE_BYTES)
      throw new AssetsRefusedError(
        `asset "${file.path}" is ${file.content.byteLength} bytes; Cloudflare's limit is ${MAX_ASSET_FILE_BYTES} bytes (25 MiB) per file`,
      );
    total += file.content.byteLength;
  }
  if (total > MAX_ASSETS_TOTAL_BYTES)
    throw new AssetsRefusedError(`the assets total ${total} bytes, more than the ${MAX_ASSETS_TOTAL_BYTES} bytes (50 MiB) this tool uploads`);
}

const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256Hex = async (data: Uint8Array | string) =>
  hex(await crypto.subtle.digest("SHA-256", typeof data === "string" ? new TextEncoder().encode(data) : (data as Uint8Array<ArrayBuffer>)));

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

interface PreparedAssets {
  /** The manifest the upload session takes: served path -> {hash (32 hex), size}. */
  manifest: Record<string, { hash: string; size: number }>;
  /** Each distinct hash's base64 contents and content type. */
  byHash: Map<string, { base64: string; contentType: string }>;
  /** sha256 over the sorted manifest: what the deploy fingerprint records. */
  hash: string;
}

/**
 * Checks the assets and computes the upload manifest. A file's hash is the first 32 hex characters of sha256 over its
 * base64 contents followed by its extension (the scheme Cloudflare's own example and Wrangler use): the same file always
 * gets the same hash, so an unchanged file is never uploaded twice.
 */
export async function prepareAssets(files: readonly AssetFile[]): Promise<PreparedAssets> {
  checkAssets(files);
  const manifest: Record<string, { hash: string; size: number }> = {};
  const byHash = new Map<string, { base64: string; contentType: string }>();
  for (const file of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const base64 = toBase64(file.content);
    const hash = (await sha256Hex(base64 + extensionOf(file.path))).slice(0, 32);
    manifest[file.path] = { hash, size: file.content.byteLength };
    // The content type is part of what is served, so it is part of the fingerprint too.
    byHash.set(hash, { base64, contentType: file.contentType ?? contentTypeFor(file.path) });
  }
  const typed = Object.fromEntries(Object.entries(manifest).map(([path, m]) => [path, { ...m, type: byHash.get(m.hash)!.contentType }]));
  return { manifest, byHash, hash: await sha256Hex(JSON.stringify(typed)) };
}

/** The fingerprint of an asset set (sha256 over paths, sizes, content hashes and types); "" for none. */
export async function assetsHashOf(files: readonly AssetFile[] | undefined): Promise<string> {
  if (!files || files.length === 0) return "";
  return (await prepareAssets(files)).hash;
}

/** What uploadAssets needs from the REST client (createClient gives both). */
interface AssetsUploadClient {
  createAssetsUploadSession(scriptName: string, manifest: Record<string, { hash: string; size: number }>): Promise<{ jwt: string; buckets: string[][] }>;
  uploadAssetsBucket(uploadJwt: string, files: Array<{ hash: string; base64: string; contentType: string }>): Promise<{ jwt?: string }>;
}

interface AssetsUploadResult {
  /** The completion token the script upload's metadata carries. Valid for one hour; never stored or logged. */
  completionJwt: string;
  manifestFiles: number;
  uploadedFiles: number;
  buckets: number;
  hash: string;
}

/** Runs the direct-upload flow for one script and returns the completion token for its upload's metadata. */
export async function uploadAssets(client: AssetsUploadClient, scriptName: string, files: readonly AssetFile[]): Promise<AssetsUploadResult> {
  const prepared = await prepareAssets(files);
  const session = await client.createAssetsUploadSession(scriptName, prepared.manifest);
  const buckets = session.buckets.filter((bucket) => bucket.length > 0);
  let completion: string | undefined = buckets.length === 0 ? session.jwt : undefined;
  let uploaded = 0;
  for (const bucket of buckets) {
    const parts = bucket.map((hash) => {
      const file = prepared.byHash.get(hash);
      if (!file) throw new AssetsRefusedError(`Cloudflare asked for an asset this deploy did not list (hash ${hash})`);
      return { hash, ...file };
    });
    const answer = await client.uploadAssetsBucket(session.jwt, parts);
    uploaded += parts.length;
    if (answer.jwt) completion = answer.jwt;
  }
  if (!completion) throw new AssetsRefusedError("Cloudflare accepted every asset bucket but gave no completion token");
  return {
    completionJwt: completion,
    manifestFiles: Object.keys(prepared.manifest).length,
    uploadedFiles: uploaded,
    buckets: buckets.length,
    hash: prepared.hash,
  };
}

/** The upload metadata fields that attach an uploaded asset set to the script (or version) being uploaded. */
export function assetsMetadata(completionJwt: string): { assets: { jwt: string; config: typeof ASSETS_CONFIG } } {
  return { assets: { jwt: completionJwt, config: ASSETS_CONFIG } };
}

/** The binding that makes the assets reachable from the Worker's code (env.ASSETS.fetch). */
export const ASSETS_BINDING_METADATA = { type: "assets", name: ASSETS_BINDING } as const;

/** Assembled project files (text) under public/ as asset files: "public/index.html" -> "/index.html". */
export function assetsFromProjectFiles(files: Record<string, string>): AssetFile[] {
  const encoder = new TextEncoder();
  return Object.keys(files)
    .filter((path) => path.startsWith("public/"))
    .sort()
    .map((path) => ({ path: path.slice("public".length), content: encoder.encode(files[path]!) }));
}
