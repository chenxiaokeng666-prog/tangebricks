import { projectIntegrationToNodes } from "./schemas.ts";
import type { Catalog, IntegrationManifestFile } from "./schemas.ts";

// Story 6.13: integrations a builder imported into one project (from an OpenAPI, Swagger 2.0 or Google Discovery spec).
// They live in that project's blueprint state, never in the shipped catalog. Every place that reads the catalog for a
// project reads it through `withProjectIntegrations`, so the project's own `int:<app>.*` nodes are known there and
// nowhere else. A merged entry is marked `scope: "project"`.

/** The file the assembler writes when the project has imported integrations; the deploy bundle reads it. */
export const PROJECT_INTEGRATIONS_FILE = "project-integrations.json";

/**
 * The catalog for one project: the shipped catalog plus that project's imported integrations. A project integration
 * never replaces a shipped one (the import refuses a colliding app, INTEGRATION_APP_EXISTS). With none, the catalog
 * itself is returned, unchanged.
 */
export function withProjectIntegrations(
  catalog: Catalog,
  manifests: Readonly<Record<string, IntegrationManifestFile>> | readonly IntegrationManifestFile[] | undefined,
): Catalog {
  const list = manifests === undefined ? [] : Array.isArray(manifests) ? manifests : Object.values(manifests);
  if (list.length === 0) return catalog;
  const integrations: NonNullable<Catalog["integrations"]> = { ...catalog.integrations };
  for (const manifest of list) {
    if (integrations[manifest.app]) continue;
    integrations[manifest.app] = { manifest, nodes: projectIntegrationToNodes(manifest), scope: "project" };
  }
  return { ...catalog, integrations };
}

/** The project-scoped integration manifests in a catalog, sorted by app. */
export function projectIntegrationManifests(catalog: Catalog): IntegrationManifestFile[] {
  return Object.values(catalog.integrations ?? {})
    .filter((entry) => entry.scope === "project")
    .map((entry) => entry.manifest)
    .sort((a, b) => (a.app < b.app ? -1 : a.app > b.app ? 1 : 0));
}

const KNOWN_KEY_PREFIX =
  /(?:^|[^A-Za-z0-9])(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abposr]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const AUTH_SCHEME_VALUE = /^(?:Bearer|Basic|Token|Bot)\s+[A-Za-z0-9._~+/=-]{8,}$/i;
const KEY_IN_URL = /[?&](?:api[_-]?key|access[_-]?token|token|key|secret|client[_-]?secret|password|sig|signature)=[^&#\s]{4,}/i;

/**
 * Whether a value looks like a key, token or password: a known key format (Stripe, AWS, GitHub, Slack, Google, a JWT,
 * a PEM private key), an `Authorization`-style value, a URL carrying a key in its query, or a long opaque token (24+
 * characters of letters and digits, mixing both, with no spaces). Used to keep credentials out of imported manifests.
 * `{ opaque: false }` checks the unmistakable formats only (no opaque-token guess), for free text such as descriptions.
 */
export function looksLikeCredentialValue(value: string, options: { opaque?: boolean } = {}): boolean {
  const text = value.trim();
  if (text.length < 8) return false;
  if (KNOWN_KEY_PREFIX.test(text) || AUTH_SCHEME_VALUE.test(text) || KEY_IN_URL.test(text)) return true;
  if (options.opaque === false) return false;
  if (text.length >= 24 && /^[A-Za-z0-9_\-+/=.]+$/.test(text) && /[0-9]/.test(text) && /[A-Za-z]/.test(text)) {
    // An opaque token mixes letters and digits with no word structure; an identifier like "listUsersV2ByOrganization"
    // has few digits. Require at least 4 digits and at least 4 letters.
    const digits = (text.match(/[0-9]/g) ?? []).length;
    const letters = (text.match(/[A-Za-z]/g) ?? []).length;
    return digits >= 4 && letters >= 4;
  }
  return false;
}
