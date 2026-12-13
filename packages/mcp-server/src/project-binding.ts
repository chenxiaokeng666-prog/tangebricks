// Story 4.15: an agent connected with a token bound to one project is told that project, so it never has to guess it.
// Both MCP servers (this package's and Studio's /mcp) fill a token caller's missing `project` with the token's project
// before the arguments are checked; these helpers only change what the caller is told, never what is checked.

/** The `instructions` line for a caller whose token is bound to `projectId`. */
export function boundProjectInstructions(projectId: string): string {
  return `This connection is bound to the project "${projectId}". Every tool's project argument defaults to it, so you can leave project out.`;
}

/** The refusal for a call naming any project but the token's own. It names the token's project and nothing about the one asked for. */
export function boundProjectRefusal(projectId: string): string {
  return `this token is bound to the project "${projectId}"; leave project out or use "${projectId}"`;
}

/**
 * The advertised tool list for a token caller: `project` is not required, and its description says it defaults to this
 * connection's project. The tools' own schemas are unchanged.
 */
export function withBoundProject<T extends { inputSchema: Record<string, unknown> }>(tools: ReadonlyArray<T>, projectId: string): T[] {
  return tools.map((tool) => {
    const properties = tool.inputSchema.properties as Record<string, unknown> | undefined;
    if (!properties || !("project" in properties)) return tool;
    const required = Array.isArray(tool.inputSchema.required) ? (tool.inputSchema.required as unknown[]).filter((key) => key !== "project") : undefined;
    const project = {
      ...(properties.project as Record<string, unknown>),
      description: `Optional: defaults to this connection's project ("${projectId}").`,
    };
    const inputSchema: Record<string, unknown> = { ...tool.inputSchema, properties: { ...properties, project } };
    if (required === undefined || required.length === 0) delete inputSchema.required;
    else inputSchema.required = required;
    return { ...tool, inputSchema };
  });
}
