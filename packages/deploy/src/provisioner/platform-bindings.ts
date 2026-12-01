// Story 3.5: bindings a Worker gets from the platform itself, with nothing to create or ledger. Today that is Workers AI:
// the assembler records `"platformBindings": [{ "type": "ai", "name": "AI" }]` in the project's lock (project.json) when a
// first-party brick declares an "ai" binding, and a real upload attaches it as `{ type: "ai", name: "AI" }`. Generic
// (R11): any assembled project that records one gets it, whichever brick declared it.

const BINDING_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** Names the upload itself uses (the database, the assets, the graph Workflow, the blob store, the script sandbox). */
const RESERVED = new Set(["DB", "ASSETS", "GRAPH_RUNNER", "INTEGRATION_BLOBS", "SCRIPT_DISPATCH", "SCRIPT_LOADER"]);
/** Prefixes the platform keeps for itself (its own variables and secrets, isolated bricks' service bindings). */
const RESERVED_PREFIXES = ["PX_", "POC_", "BRICK_"];

/**
 * The platform bindings the assembled project's lock asks for (`[{ type: "ai", name }]`), checked: only the "ai" type, at
 * most one, a valid upper-case name, not a name the platform reserves, and not one of `takenNames` (the upload's other
 * bindings and secrets). Anything else is refused rather than uploaded. A project with no lock or none recorded gets none.
 */
export function platformBindingsFromProjectFiles(files: Record<string, string>, takenNames: Iterable<string> = []): Array<Record<string, unknown>> {
  const text = files["project.json"];
  if (typeof text !== "string") return [];
  let recorded: unknown;
  try {
    recorded = (JSON.parse(text) as { platformBindings?: unknown }).platformBindings;
  } catch {
    return [];
  }
  if (recorded === undefined) return [];
  if (!Array.isArray(recorded) || recorded.length > 1) throw new Error("the project's lock lists platform bindings that are not one Workers AI binding");
  const taken = new Set(takenNames);
  return recorded.map((entry: unknown) => {
    const b = (typeof entry === "object" && entry !== null ? entry : {}) as { type?: unknown; name?: unknown };
    if (b.type !== "ai" || Object.keys(b).some((k) => k !== "type" && k !== "name"))
      throw new Error("the project's lock lists a platform binding that is not Workers AI");
    if (typeof b.name !== "string" || !BINDING_NAME.test(b.name)) throw new Error("the project's lock has a Workers AI binding with no valid name");
    const name = b.name;
    if (RESERVED.has(name) || RESERVED_PREFIXES.some((p) => name.startsWith(p))) {
      throw new Error(`the project's lock names its Workers AI binding "${name}", a name the platform reserves`);
    }
    if (taken.has(name)) throw new Error(`the project's lock names its Workers AI binding "${name}", which another binding already uses`);
    return { type: "ai", name };
  });
}

/** The platform's range for a Worker's CPU limit per request (ms): up to 5 minutes, on Workers Paid. */
const CPU_MS_MIN = 10;
const CPU_MS_MAX = 300_000;

/**
 * Story 6.17: the CPU limit (ms per request) the assembled project's lock asks for (`"limits": { "cpuMs": 1000 }`, from a
 * brick's `cpuLimits`), checked: a whole number from 10 to 300,000. Undefined when the lock records none (the platform's
 * default limit stays). Anything else is refused rather than uploaded. Generic (R11): whichever brick asked for it.
 */
export function cpuLimitFromProjectFiles(files: Record<string, string>): number | undefined {
  const text = files["project.json"];
  if (typeof text !== "string") return undefined;
  let recorded: unknown;
  try {
    recorded = (JSON.parse(text) as { limits?: unknown }).limits;
  } catch {
    return undefined;
  }
  if (recorded === undefined) return undefined;
  const limits = (typeof recorded === "object" && recorded !== null ? recorded : {}) as { cpuMs?: unknown };
  if (Object.keys(limits).some((k) => k !== "cpuMs")) throw new Error("the project's lock lists limits other than cpuMs");
  const cpuMs = limits.cpuMs;
  if (typeof cpuMs !== "number" || !Number.isSafeInteger(cpuMs) || cpuMs < CPU_MS_MIN || cpuMs > CPU_MS_MAX)
    throw new Error(`the project's lock asks for a CPU limit that is not a whole number of ms from ${CPU_MS_MIN} to ${CPU_MS_MAX}`);
  return cpuMs;
}
