import { useEffect, useState } from "react";
import { mcpAddToClaudeDesktop, mcpRemoveFromClaudeDesktop, mcpSetup, type McpSetup } from "../api";
import { copyText } from "../lib/clipboard";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/**
 * Settings > Claude: connect Claude to ForgeGIT's MCP server. Claude Desktop with a click
 * (ForgeGIT adds itself to its config files, keeping the rest), Claude Code with a command to
 * copy. See docs/mcp.md.
 */
export function ClaudeMcpSetup() {
  const [setup, setSetup] = useState<McpSetup | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    mcpSetup().then(setSetup, (e) => setError(String(e)));
  }, []);

  const connected = Boolean(setup && setup.configs.length > 0 && setup.configs.every((config) => config.added));
  const change = async (add: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setSetup(await (add ? mcpAddToClaudeDesktop() : mcpRemoveFromClaudeDesktop()));
      setChanged(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mcp-setup">
      <div className="mcp-card">
        <div className="mcp-card-head">
          <span className="mcp-card-name">{t("claudeMcp.claudeDesktop")}</span>
          {setup && (
            <span className={`mcp-state${connected ? " on" : ""}`}>
              {connected ? t("claudeMcp.connected") : setup.desktopFound ? t("claudeMcp.notConnected") : t("claudeMcp.notInstalled")}
            </span>
          )}
          <div className="mcp-card-actions">
            {connected ? (
              <Button kind="outline" onClick={() => change(false)} disabled={busy}>
                <span className="button-label">{t("claudeMcp.remove")}</span>
              </Button>
            ) : (
              <Button kind="primary" onClick={() => change(true)} disabled={busy || !setup?.desktopFound}>
                <span className="button-label">{t("claudeMcp.addToClaudeDesktop")}</span>
              </Button>
            )}
          </div>
        </div>
        <div className="mcp-card-meta">
          {changed ? (connected ? t("claudeMcp.restartToConnect") : t("claudeMcp.restartToDisconnect")) : t("claudeMcp.whatClaudeCanDo")}
        </div>
        {error && <div className="mcp-error">{error}</div>}
      </div>
      {setup && (
        <div className="mcp-card">
          <div className="mcp-card-head">
            <span className="mcp-card-name">{t("claudeMcp.claudeCode")}</span>
            <div className="mcp-card-actions">
              <Button
                kind="outline"
                onClick={() => {
                  void copyText(setup.claudeCode);
                  setCopied(true);
                }}
              >
                <span className="button-label">{copied ? t("claudeMcp.copied") : t("claudeMcp.copyCommand")}</span>
              </Button>
            </div>
          </div>
          <div className="mcp-card-meta">{t("claudeMcp.runThisInATerminal")}</div>
          <code className="mcp-command selectable">{setup.claudeCode}</code>
        </div>
      )}
    </div>
  );
}
