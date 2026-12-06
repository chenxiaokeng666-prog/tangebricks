import { Button } from "../../ui/button.tsx";
import { CodeBlock } from "../../ui/code-block.tsx";
import { Dialog } from "../../ui/dialog.tsx";

// Story 8.9 review fix 3: "Connect your coding agent" on an empty project's Overview. Until the Agents page (epic 11)
// lists agents and issues tokens, this dialog gives the connection setup Studio already documents (docs/mcp-setup.md):
// a Studio MCP token bound to this project, issued by an owner or admin with the existing token route, and the MCP
// server address with the client config that reads the token from an environment variable. It replaces the old
// Overview's hard-coded MCP snippet, with this project's own values.

/** Studio's MCP address: this Studio's origin plus /mcp. */
function studioMcpUrl(base: string): string {
  return new URL("/mcp", base).href;
}

/** The setup an agent needs, with this project's values; tokens are never shown, only the variable that holds one. */
function agentSetup(project: string, orgId: string | null, mcpUrl: string) {
  return {
    tokenRequest: [
      `POST /api/orgs/${orgId ?? "<your org id>"}/mcp-tokens`,
      JSON.stringify({ projectId: project, scopes: ["read", "edit"], clientName: "claude-code" }, null, 2),
    ].join("\n"),
    claudeCode: `claude mcp add --transport http tangebricks ${mcpUrl} --header "Authorization: Bearer $STUDIO_MCP_TOKEN"`,
    mcpJson: JSON.stringify({ mcpServers: { tangebricks: { type: "http", url: mcpUrl, headers: { Authorization: "Bearer ${STUDIO_MCP_TOKEN}" } } } }, null, 2),
  };
}

export interface ConnectAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  project: string;
  orgId: string | null;
}

export function ConnectAgentDialog({ open, onOpenChange, project, orgId }: ConnectAgentDialogProps) {
  const setup = agentSetup(project, orgId, studioMcpUrl(document.baseURI));
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Connect your coding agent"
      description="Your agent builds through Studio's MCP server. What it changes waits in Inbox until you accept it."
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          Done
        </Button>
      }
    >
      <div data-testid="connect-agent-setup" className="flex min-w-0 flex-col gap-4">
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="type-label text-text-primary">1. Get a token for this project</h3>
          <p className="type-body text-text-secondary">
            An owner or admin issues a Studio MCP token bound to {project}. The answer shows the token once: keep it in an environment variable called
            STUDIO_MCP_TOKEN, never in a file you commit.
          </p>
          <CodeBlock label="Request that issues a token" code={setup.tokenRequest} />
        </section>
        <section className="flex min-w-0 flex-col gap-2">
          <h3 className="type-label text-text-primary">2. Add Studio to your agent</h3>
          <p className="type-body text-text-secondary">In Claude Code, run:</p>
          <CodeBlock label="Claude Code command" code={setup.claudeCode} />
          <p className="type-body text-text-secondary">Or, in any MCP client, a .mcp.json that reads the token from the variable:</p>
          <CodeBlock label="MCP client config" code={setup.mcpJson} />
        </section>
      </div>
    </Dialog>
  );
}
