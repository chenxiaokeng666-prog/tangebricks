import type { Op } from "@tangebricks/blueprint";

// Story 8.1 (EXPERIENCE.md Voice and Tone; architecture Consistency Conventions): one change of a suggested change in
// plain words, for the Inbox's change list. UI copy uses the plain names (step, data table, connection); the ids stay
// as the server sent them, because the builder searches for them. Plain summaries and grouped diff rows come later
// (stories 8.3 and 8.4); this is the list the tracer shows.

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One change, verb first ("Add the invoices data table"). */
export function describeChange(op: Op): string {
  switch (op.type) {
    case "enable_brick":
      return `Turn on the ${op.brickId} brick`;
    case "configure_brick":
      return `Change the settings of the ${op.brickId} brick`;
    case "remove_brick":
      return `Turn off the ${op.brickId} brick`;
    case "set_identity":
      return `Use ${op.identity} for sign-in`;
    case "add_entity":
      return `Add the ${op.entity.name} data table`;
    case "update_entity":
      return `Change the ${op.entity.name} data table`;
    case "remove_entity":
      return `Remove the ${op.name} data table`;
    case "add_workflow":
      return `Add the ${op.workflow.name} workflow`;
    case "remove_workflow":
      return `Remove the ${op.workflowId} workflow`;
    case "add_node":
      return `Add the step ${op.node.label ?? op.node.id} to ${op.workflowId}`;
    case "update_node":
      return `Change the step ${op.nodeId} in ${op.workflowId}`;
    case "remove_node":
      return `Remove the step ${op.nodeId} from ${op.workflowId}`;
    case "connect_edges":
      return `Add ${plural(op.edges.length, "connection", "connections")} between steps in ${op.workflowId}`;
    case "disconnect_edge":
      return `Remove a connection between steps in ${op.workflowId}`;
    case "bind_secret_ref":
      return `Use the secret ${op.secretName} in ${op.targetId}`;
    case "unbind_secret_ref":
      return `Stop using the secret ${op.secretName} in ${op.targetId}`;
    case "set_metadata":
      return "Change the project's details";
    case "set_assets":
      return `Replace the static files (${plural(Object.keys(op.assets).length, "file", "files")})`;
    case "set_integration":
      return op.integration ? `Import the ${op.app} API` : `Remove the imported ${op.app} API`;
    default:
      return "Change the project";
  }
}

/** "1 change", "3 changes". */
export function changeCount(n: number): string {
  return plural(n, "change", "changes");
}
