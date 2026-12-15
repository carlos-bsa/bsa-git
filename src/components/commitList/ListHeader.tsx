import { useRef, type RefObject } from "react";
import { ViewIcon } from "../Icons";
import { ResizeHandle } from "../ResizeHandle";
import { Button } from "../ui/Button";
import { isMac } from "../../lib/platform";
import { clamp, labelsBesideMessage, MAX_DRAGGED_GRAPH_WIDTH, MAX_REFS_WIDTH, MIN_GRAPH_WIDTH, MIN_REFS_WIDTH, type ColumnOptions, type ColumnWidths, type VisibleColumns } from "./layout";
import { t } from "../../i18n";

interface Props {
  columns: string;
  visible: VisibleColumns;
  options: ColumnOptions;
  narrow: boolean;
  /** The widths the branch and graph columns have now. */
  refsWidth: number;
  graphWidth: number;
  columnWidths: ColumnWidths;
  onColumnWidths: (widths: ColumnWidths) => void;
  /** Room for the scrollbar on the right. */
  scrollbar: number;
  onContextMenu: (x: number, y: number) => void;
  /** The View button at the end of the headings, which the View panel opens under. */
  viewButton: RefObject<HTMLButtonElement | null>;
  /** Opens the View panel, or closes it. */
  onViewMenu: () => void;
}

/**
 * The column headings, where the branch and graph columns can be dragged wider (double-click
 * resets them), and at their end the View button: how the list and its graph look. With the
 * labels beside the messages there's no branch column, so no heading for it.
 */
export function ListHeader({ columns, visible, options, narrow, refsWidth, graphWidth, columnWidths, onColumnWidths, scrollbar, onContextMenu, viewButton, onViewMenu }: Props) {
  /** Column widths when a drag started. */
  const dragStart = useRef({ refs: 0, graph: 0 });
  const startDrag = () => (dragStart.current = { refs: refsWidth, graph: graphWidth });
  return (
    <div
      className="list-header"
      style={{ gridTemplateColumns: columns, paddingRight: scrollbar }}
      role="presentation"
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu(event.clientX, event.clientY);
      }}
    >
      {!labelsBesideMessage(options) && (
        <div className="refs-heading">
          <span className="list-heading-text">{t("listHeader.branchTag")}</span>
          <ResizeHandle
            onResizeStart={startDrag}
            onResize={(delta) => onColumnWidths({ ...columnWidths, refs: clamp(dragStart.current.refs + delta, MIN_REFS_WIDTH, MAX_REFS_WIDTH) })}
            onReset={() => onColumnWidths({ ...columnWidths, refs: null })}
          />
        </div>
      )}
      <div className="graph-heading">
        <span className="list-heading-text">{t("common.graph")}</span>
        <ResizeHandle
          onResizeStart={startDrag}
          onResize={(delta) =>
            onColumnWidths({ ...columnWidths, graph: clamp(dragStart.current.graph + delta, MIN_GRAPH_WIDTH, MAX_DRAGGED_GRAPH_WIDTH) })
          }
          onReset={() => onColumnWidths({ ...columnWidths, graph: null })}
        />
      </div>
      <div className="message-heading">
        <span className="list-heading-text">{t("listHeader.message")}</span>
      </div>
      {visible.author && (
        <div className="author-heading">
          <span className="list-heading-text">{narrow ? "" : t("common.author")}</span>
        </div>
      )}
      {visible.date && (
        <div className="date-heading">
          <span className="list-heading-text">{options.dateKind === "committed" ? t("listHeader.committed") : t("common.date")}</span>
        </div>
      )}
      {visible.sha && (
        <div className="sha-heading">
          <span className="list-heading-text">SHA</span>
        </div>
      )}
      <Button ref={viewButton} kind="icon" className="list-header-view" style={{ right: scrollbar }} onClick={onViewMenu} title={t("listHeader.viewOptionsValue", { value: isMac ? "⇧⌘O" : "Ctrl+Shift+O" })} aria-label={t("listHeader.viewOptions")}>
        <ViewIcon size={14} />
      </Button>
    </div>
  );
}
