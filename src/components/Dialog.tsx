import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { animate } from "../lib/motion";
import { CloseIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  title: string;
  children: ReactNode;
  /** The buttons, right-aligned at the bottom. */
  buttons: ReactNode;
  error?: string | null;
  /** A button shown with the error, like "Stash changes and retry". */
  errorAction?: { label: string; onClick: () => void } | null;
  /** While true, clicking outside or pressing Esc doesn't close the dialog. */
  busy?: boolean;
  /** Room for a list, like the commits of an interactive rebase. */
  wide?: boolean;
  /** For a dialog laid out its own way. */
  className?: string;
  /** A close button (×) in the corner, for a window that's read rather than filled in. */
  closable?: boolean;
  onCancel: () => void;
}

const FOCUSABLE = "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex='-1'])";

/** Tab and Shift+Tab go around the dialog's own controls, never behind it. */
function keepFocusInside(event: KeyboardEvent<HTMLDivElement>) {
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => !element.hidden);
  if (all.length === 0) return;
  const first = all[0];
  const last = all[all.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === event.currentTarget)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * A modal dialog. Esc or a click outside cancels it. The keyboard stays inside it while
 * it's open, and goes back to where it was when it closes.
 */
export function Dialog({ title, children, buttons, error, errorAction, busy, wide, className, closable, onCancel }: Props) {
  const box = useRef<HTMLDivElement>(null);
  // Closing, the dimmed background fades away instead of vanishing.
  useLayoutEffect(() => {
    const backdrop = box.current?.parentElement;
    if (!backdrop) return;
    return () => {
      const style = getComputedStyle(backdrop);
      const scrim = document.createElement("div");
      scrim.setAttribute("aria-hidden", "true");
      scrim.style.cssText = `position: fixed; inset: 0; z-index: ${style.zIndex}; background: ${style.backgroundColor}; pointer-events: none;`;
      document.body.appendChild(scrim);
      const fade = animate(scrim, [{ opacity: 1 }, { opacity: 0 }], { duration: 180, easing: "ease-out", fill: "forwards" });
      if (fade) fade.finished.then(() => scrim.remove(), () => scrim.remove());
      else scrim.remove();
    };
  }, []);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Unless a field asked for the focus (autoFocus), the dialog itself takes it.
    if (box.current && !box.current.contains(document.activeElement)) box.current.focus();
    return () => {
      if (before?.isConnected) before.focus();
      // What had the focus is gone (a button that changed): the dialog underneath, if any.
      else document.querySelector<HTMLElement>(".dialog[aria-modal]")?.focus();
    };
  }, []);
  // A button that was clicked and then disabled (or removed) drops the focus outside the
  // dialog: Esc still closes it, if it's the one on top.
  const cancel = useRef({ onCancel, busy });
  cancel.current = { onCancel, busy };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const dialogs = document.querySelectorAll(".dialog[aria-modal]");
      if (dialogs[dialogs.length - 1] !== box.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (!cancel.current.busy) cancel.current.onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  return (
    <div className="dialog-backdrop" onMouseDown={() => !busy && onCancel()}>
      <div
        ref={box}
        className={`dialog${wide ? " wide" : ""}${className ? ` ${className}` : ""}`}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            if (!busy) onCancel();
          } else if (event.key === "Tab") {
            keepFocusInside(event);
          }
        }}
      >
        <h2>{title}</h2>
        {closable && (
          <Button kind="icon" className="dialog-close" onClick={onCancel} disabled={busy} aria-label={t("common.close")} title={t("common.closeEsc")}>
            <CloseIcon size={14} />
          </Button>
        )}
        {children}
        {error && (
          <div className="error-banner">
            <span>{error}</span>
            {errorAction && (
              <button className="error-action" onClick={errorAction.onClick} disabled={busy}>
                {errorAction.label}
              </button>
            )}
          </div>
        )}
        <div className="dialog-buttons">{buttons}</div>
      </div>
    </div>
  );
}
