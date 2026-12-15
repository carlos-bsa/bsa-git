import { useLayoutEffect, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from "react";
import { openInBrowser } from "../lib/weblinks";
import { Markdown } from "./Markdown";
import { t } from "../i18n";

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string };

/** How tall the box grows, in pixels, before it scrolls instead. */
const GROW_LIMIT = 320;

/**
 * A box for writing Markdown (a comment, a review, a pull request's description), with
 * Write and Preview tabs as on GitHub: Preview shows it as it will look there.
 * Ctrl/⌘+Shift+P switches between them. The box grows with what you write (up to
 * GROW_LIMIT, then it scrolls), and the preview keeps its height, so nothing jumps.
 */
export function MarkdownField({ value, className, onKeyDown, ...rest }: Props) {
  const [previewing, setPreviewing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const height = useRef(0);
  // Grow with the text: measure from the rows' height, so deleting lines shrinks it too.
  useLayoutEffect(() => {
    const box = input.current;
    if (!box) return;
    box.style.height = "";
    const border = box.offsetHeight - box.clientHeight;
    if (box.scrollHeight > box.clientHeight) box.style.height = `${Math.min(box.scrollHeight + border, GROW_LIMIT)}px`;
  }, [value, previewing]);
  const show = (preview: boolean) => {
    if (preview && input.current) height.current = input.current.offsetHeight;
    setPreviewing(preview);
    if (!preview) requestAnimationFrame(() => input.current?.focus());
  };
  const switchKey = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "p" && event.shiftKey && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      show(!previewing);
      return true;
    }
    return false;
  };
  return (
    <div className={`markdown-field${previewing ? " previewing" : ""}`}>
      <div className="markdown-field-tabs" role="tablist" aria-label={t("markdownField.writeOrPreview")}>
        <button type="button" role="tab" aria-selected={!previewing} className={`markdown-field-tab${previewing ? "" : " on"}`} onClick={() => show(false)}>
          <span className="button-label">{t("markdownField.write")}</span>
        </button>
        <button type="button" role="tab" aria-selected={previewing} className={`markdown-field-tab${previewing ? " on" : ""}`} onClick={() => show(true)}>
          <span className="button-label">{t("markdownField.preview")}</span>
        </button>
        <span className="markdown-field-hint">{t("markdownField.markdown")}</span>
      </div>
      {previewing ? (
        <div
          className="markdown-field-preview"
          tabIndex={0}
          style={{ minHeight: height.current || undefined }}
          onKeyDown={(event) => switchKey(event)}
          aria-label={t("markdownField.preview")}
        >
          {value.trim() ? <Markdown text={value} openUrl={openInBrowser} /> : <p className="markdown-field-empty">{t("markdownField.nothingToPreviewYet")}</p>}
        </div>
      ) : (
        <textarea
          spellCheck
          {...rest}
          ref={input}
          className={`markdown-field-input${className ? ` ${className}` : ""}`}
          value={value}
          onKeyDown={(event) => {
            if (!switchKey(event)) onKeyDown?.(event);
          }}
        />
      )}
    </div>
  );
}
