import { PROTOCOL_VERSION, SERVER_INFO, boundProjectInstructions, toolDescriptions, withBoundProject } from "@tangebricks/mcp-server";
import type { StudioCaller } from "../auth.ts";

// Story 4.15: what Studio's /mcp tells a caller on initialize and tools/list. A token caller is told its one project
// (the `instructions` line) and sees `project` as optional, because the handler fills it with the token's project. A
// signed-in person (a session caller) has no project default, so its view is unchanged: `project` stays required.

export function studioMcpInitializeResult(caller: StudioCaller): Record<string, unknown> {
  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    ...(caller.kind === "mcp_token" ? { instructions: boundProjectInstructions(caller.projectId) } : {}),
  };
}

export function studioMcpToolList(caller: StudioCaller): Array<ReturnType<typeof toolDescriptions>[number]> {
  const tools = toolDescriptions();
  return caller.kind === "mcp_token" ? withBoundProject(tools, caller.projectId) : tools;
}
