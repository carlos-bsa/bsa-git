// Connecting Claude to ForgeGIT's MCP server (`forgegit --mcp`, src-tauri/src/mcp.rs).
import { invoke } from "./invoke";
import type { McpConfig, McpSetup } from "./generated";
export type { McpConfig, McpSetup };

/** How ForgeGIT is connected to Claude: Claude Desktop's config files, and the Claude Code command. */
export function mcpSetup(): Promise<McpSetup> {
  return invoke("mcp_setup", {});
}

/** Add ForgeGIT to Claude Desktop's config (each of its config files, keeping the rest). */
export function mcpAddToClaudeDesktop(): Promise<McpSetup> {
  return invoke("mcp_add_to_claude_desktop", {});
}

/** Take ForgeGIT out of Claude Desktop's config. */
export function mcpRemoveFromClaudeDesktop(): Promise<McpSetup> {
  return invoke("mcp_remove_from_claude_desktop", {});
}
