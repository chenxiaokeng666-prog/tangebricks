import type { Catalog } from "@tangebricks/assembler";
import type { ApplyOpResult, BlueprintValidationError } from "./apply.ts";
import {
  IMPORTED_APP_PATTERN,
  PROJECT_INTEGRATIONS_MAX,
  ProjectIntegrationSchema,
  manifestCredentialProblems,
  projectIntegrationsProblem,
} from "./integrations.ts";
import type { ProjectIntegration } from "./integrations.ts";
import type { SetIntegrationOp } from "./ops.ts";
import { normalizeBlueprintState } from "./schema.ts";
import type { BlueprintState } from "./schema.ts";

// Story 6.13: applying `set_integration`, which adds an imported integration to one project's state or removes it.

const refuse = (code: string, message: string, suggestedFix?: string, path = "integrations"): ApplyOpResult => ({
  ok: false,
  errors: [{ code, path, message, ...(suggestedFix ? { suggestedFix } : {}) } satisfies BlueprintValidationError],
});

/** Workflow nodes that use one of the app's operations (`int:<app>.<operationId>`), as "<workflow>/<node>". */
function nodesUsing(state: BlueprintState, app: string): string[] {
  const prefix = `int:${app}.`;
  return state.workflows.flatMap((w) => w.nodes.filter((n) => n.type.startsWith(prefix)).map((n) => `${w.id}/${n.id}`));
}

export function applySetIntegration(state: BlueprintState, op: SetIntegrationOp, baseCatalog: Catalog): ApplyOpResult {
  const path = `integrations.${op.app}`;
  const existing = state.integrations?.[op.app];
  const { [op.app]: _previous, ...others } = state.integrations ?? {};

  if (op.integration === null) {
    if (!existing)
      return refuse("UNKNOWN_INTEGRATION", `no imported integration "${op.app}" in this project`, "Check the project's imported integrations", path);
    const users = nodesUsing(state, op.app);
    if (users.length > 0)
      return refuse(
        "INTEGRATION_IN_USE",
        `imported integration "${op.app}" is used by ${users.length} workflow node(s): ${users.slice(0, 5).join(", ")}`,
        `Remove the int:${op.app}.* nodes first`,
        path,
      );
    const { integrations: _all, ...rest } = state;
    const nextState = normalizeBlueprintState(Object.keys(others).length > 0 ? { ...rest, integrations: others } : rest);
    return { ok: true, state: nextState, inverseOps: [{ opId: `${op.opId}:inv`, type: "set_integration", app: op.app, integration: existing }] };
  }

  if (!IMPORTED_APP_PATTERN.test(op.app))
    return refuse(
      "INVALID_INTEGRATION_APP",
      `invalid app id "${op.app}"`,
      "Use a lowercase slug of 2-40 characters: a letter, then letters, digits or -",
      path,
    );
  if (baseCatalog.integrations?.[op.app] || baseCatalog.nodePacks?.[op.app] || baseCatalog.bricks[op.app])
    return refuse("INTEGRATION_APP_EXISTS", `"${op.app}" is already a catalog integration or brick`, "Choose another app id for the import", path);
  if (existing)
    return refuse("INTEGRATION_APP_EXISTS", `this project already has an imported integration "${op.app}"`, "Remove it first, or choose another app id", path);
  if (Object.keys(others).length >= PROJECT_INTEGRATIONS_MAX)
    return refuse(
      "INTEGRATION_LIMIT",
      `a project holds at most ${PROJECT_INTEGRATIONS_MAX} imported integrations`,
      "Remove an imported integration first",
      path,
    );

  const parsed = ProjectIntegrationSchema.safeParse(op.integration);
  if (!parsed.success)
    return {
      ok: false,
      errors: parsed.error.issues.slice(0, 20).map((issue) => ({
        code: "INVALID_INTEGRATION",
        path: [path, ...issue.path.map(String)].join("."),
        message: issue.message,
        suggestedFix: "Import the API again from Studio or the import_api tool",
      })),
    };
  const record: ProjectIntegration = parsed.data;
  const manifest = record.manifest;
  if (manifest.app !== op.app) return refuse("INVALID_INTEGRATION", `the manifest's app "${manifest.app}" is not "${op.app}"`, undefined, path);

  // Never stored: credentials. The import strips them; anything that still looks like one is refused here.
  const credentialProblems = manifestCredentialProblems(manifest);
  if (credentialProblems.length > 0)
    return refuse(
      "INTEGRATION_CREDENTIAL_PRESENT",
      `the manifest carries a value that may be a credential at ${credentialProblems.slice(0, 5).join(", ")}`,
      "Import again; credentials are connected through Studio's connections, never stored in the blueprint",
      path,
    );

  // A selected operation the runtime cannot run faithfully is refused, naming it.
  const opIds = new Set(manifest.operations.map((o) => o.operationId));
  const blocking = manifest.fidelity.unsupported.filter((e) => e.blocking && (e.op === null || opIds.has(e.op)));
  if (blocking.length > 0) {
    const named = [...new Set(blocking.map((e) => e.op ?? "<document>"))];
    return refuse(
      "INTEGRATION_BLOCKING_OPERATION",
      `operation(s) ${named.join(", ")} cannot run faithfully (${[...new Set(blocking.map((e) => e.code))].join(", ")})`,
      "Deselect the named operations and import again",
      path,
    );
  }

  // Every approximated or unsupported entry was acknowledged.
  const acked = new Set(record.acknowledged.map((a) => `${a.op ?? ""}\u0000${a.code}\u0000${a.pointer}`));
  const missing = manifest.fidelity.unsupported.filter((e) => !acked.has(`${e.op ?? ""}\u0000${e.code}\u0000${e.pointer}`));
  if (missing.length > 0)
    return refuse(
      "INTEGRATION_UNACKNOWLEDGED",
      `${missing.length} approximated or unsupported entr${missing.length === 1 ? "y is" : "ies are"} not acknowledged (first: ${missing[0]!.code} at ${missing[0]!.pointer})`,
      "Review the import report and acknowledge every approximated or unsupported entry",
      path,
    );

  const nextIntegrations = { ...others, [op.app]: record };
  const tooLarge = projectIntegrationsProblem(nextIntegrations, state.assets);
  if (tooLarge) return refuse(tooLarge.code, tooLarge.message, "Select fewer operations, or remove an imported integration or some static assets", path);

  const nextState = normalizeBlueprintState({ ...state, integrations: nextIntegrations });
  return { ok: true, state: nextState, inverseOps: [{ opId: `${op.opId}:inv`, type: "set_integration", app: op.app, integration: null }] };
}
