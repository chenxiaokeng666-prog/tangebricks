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
