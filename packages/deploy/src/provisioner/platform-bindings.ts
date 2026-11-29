// Story 3.5: bindings a Worker gets from the platform itself, with nothing to create or ledger. Today that is Workers AI:
// the assembler writes `"ai": { "binding": "AI" }` into the project's wrangler.jsonc when a first-party brick declares an
// "ai" binding (llm-gateway), and a real upload attaches it as `{ type: "ai", name: "AI" }`. Generic (R11): any assembled
// project with an ai binding gets it, whichever brick declared it.

const BINDING_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names the upload itself uses (the database, the assets, the graph Workflow, the access key, the sandbox). */
const RESERVED = new Set(["DB", "ASSETS", "GRAPH_RUNNER", "POC_ACCESS_KEY", "INTEGRATION_BLOBS", "SCRIPT_DISPATCH", "SCRIPT_LOADER"]);

/** The assembled wrangler.jsonc as an object: its leading `//` comment lines are dropped, the rest is JSON. */
function readWrangler(files: Record<string, string>): Record<string, unknown> | null {
  const text = files["wrangler.jsonc"];
  if (typeof text !== "string") return null;
  const body = text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
  try {
    const parsed = JSON.parse(body) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Every other binding name the wrangler.jsonc declares (databases, buckets, services, namespaces, queues, assets, vars). */
function otherBindingNames(wrangler: Record<string, unknown>): Set<string> {
  const names = new Set<string>();
  const bindingsOf = (list: unknown) => {
    if (Array.isArray(list))
      for (const item of list) if (item && typeof (item as { binding?: unknown }).binding === "string") names.add((item as { binding: string }).binding);
  };
  for (const key of ["d1_databases", "r2_buckets", "services", "dispatch_namespaces", "kv_namespaces"]) bindingsOf(wrangler[key]);
  bindingsOf((wrangler.queues as { producers?: unknown } | undefined)?.producers);
  const assets = wrangler.assets as { binding?: unknown } | undefined;
  if (typeof assets?.binding === "string") names.add(assets.binding);
  if (wrangler.vars && typeof wrangler.vars === "object") for (const key of Object.keys(wrangler.vars)) names.add(key);
  return names;
}

/**
 * The upload bindings the assembled project's wrangler.jsonc asks the platform for: `[{ type: "ai", name }]` when it
 * has a Workers AI binding, otherwise none. A malformed name, a name the platform reserves (DB, ASSETS, GRAPH_RUNNER,
 * POC_ACCESS_KEY, any PX_* or BRICK_* name, ...) or one another binding already uses is refused rather than uploaded.
 */
export function platformBindingsFromProjectFiles(files: Record<string, string>): Array<Record<string, unknown>> {
  const wrangler = readWrangler(files);
  const ai = wrangler?.ai as { binding?: unknown } | undefined;
  if (wrangler === null || ai === undefined) return [];
  if (typeof ai !== "object" || ai === null || typeof ai.binding !== "string" || !BINDING_NAME.test(ai.binding)) {
    throw new Error("the assembled wrangler.jsonc has a Workers AI binding with no valid name");
  }
  const name = ai.binding;
  if (RESERVED.has(name) || name.startsWith("PX_") || name.startsWith("BRICK_")) {
    throw new Error(`the assembled wrangler.jsonc names its Workers AI binding "${name}", a name the platform reserves`);
  }
  if (otherBindingNames(wrangler).has(name)) {
    throw new Error(`the assembled wrangler.jsonc names its Workers AI binding "${name}", which another binding already uses`);
  }
  return [{ type: "ai", name }];
}
