import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { diagnostics } from "../api";
import { bugReportUrl, type ReportSystem } from "../lib/bugReport";
import { copyText } from "../lib/clipboard";
import { formatDiagnostics } from "../lib/diagnostics";
import { isMac, isWindows } from "../lib/platform";
import { describeProblem, keepProblem } from "../lib/problems";
import { openInBrowser } from "../lib/weblinks";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** The bug report form's System for this computer. */
export const thisSystem = (): ReportSystem => (isMac ? "macOS" : isWindows ? "Windows" : "Linux");

/**
 * Opens a new bug report on GitHub with the error and the diagnostics filled in, to read,
 * change and send there.
 */
async function reportOnGitHub(problem: string) {
  const [headline] = problem.split("\n");
  const info = await diagnostics(null).catch(() => null);
  openInBrowser(
    bugReportUrl({
      title: t("errorScreen.theWindowStoppedHeadline", { headline }),
      what: t("errorScreen.anErrorStoppedTheWindowProblem", { problem }),
      diagnostics: info ? formatDiagnostics(info, []) : undefined,
      system: thisSystem(),
    }),
  );
}

interface State {
  /** What stopped the interface, as text for the log and for a report. */
  problem: string | null;
  /** The problems log, once it's been written to. */
  log: string | null;
}

/**
 * Catches an error that stops the interface, which would otherwise leave the window
 * empty: it's kept in the problems log and shown, with a way to load the window again.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { problem: null, log: null };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { problem: describeProblem(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    const problem = describeProblem(error, info.componentStack);
    this.setState({ problem });
    void keepProblem(t("errorScreen.stoppedTheWindowProblem", { problem })).then((log) => this.setState({ log }));
  }

  render() {
    if (this.state.problem === null) return this.props.children;
    return <ErrorScreen problem={this.state.problem} log={this.state.log} />;
  }
}

/** What's shown instead of the interface when an error stopped it. */
export function ErrorScreen({ problem, log }: { problem: string; log: string | null }) {
  const [copied, setCopied] = useState(false);
  const [headline] = problem.split("\n");
  const copy = async () => {
    await copyText(t("errorScreen.forgeGitStoppedWithAnErrorProblem", { problem }));
    setCopied(true);
  };
  return (
    <div className="error-screen" role="alert">
      <div className="error-screen-card">
        <h1>{t("common.somethingWentWrong")}</h1>
        <p>{t("errorScreen.anErrorStoppedTheWindowYour")}</p>
        <pre className="error-screen-details" tabIndex={0}>
          {headline}
        </pre>
        <p className="error-screen-note">
          {t("errorScreen.valueReportOnGithubOpensA", { value: log ? t("errorScreen.itsBeenSavedWithTheProblem") : "" })}
        </p>
        <div className="error-screen-buttons">
          {log && (
            <Button kind="secondary" onClick={() => void revealItemInDir(log).catch(() => {})}>
              {t("errorScreen.showProblemReports")}
            </Button>
          )}
          <Button kind="secondary" onClick={() => void copy()}>
            {copied ? t("common.copied") : t("errorScreen.copyDetails")}
          </Button>
          <Button kind="secondary" onClick={() => void reportOnGitHub(problem)} title={t("errorScreen.aNewBugReportOnGithub")}>
            {t("errorScreen.reportOnGithub")}
          </Button>
          <Button kind="primary" onClick={() => window.location.reload()} autoFocus>
            {t("errorScreen.reload")}
          </Button>
        </div>
      </div>
    </div>
  );
}
