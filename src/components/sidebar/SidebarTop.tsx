import { EyeOffIcon, SearchIcon } from "../Icons";
import { Button } from "../ui/Button";
import { t } from "../../i18n";

/** The box that narrows the sidebar to what matches. Esc empties it. */
export function SidebarFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <div className="sidebar-filter">
      <SearchIcon size={13} />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onChange("");
          }
        }}
        placeholder={t("sidebarTop.filterTheSidebar")}
        spellCheck={false}
        aria-label={t("sidebarTop.filterTheSidebar")}
      />
    </div>
  );
}

/** How many branches are hidden from the graph, or shown alone, with a way to show them all. */
export function VisibilityBar({ count, soloing, onShowAll }: { count: number; soloing: boolean; onShowAll: () => void }) {
  return (
    <div className="sidebar-visibility">
      <EyeOffIcon size={13} />
      <span>{soloing ? t("sidebarTop.showingOnlyCountBranches", { count: count }) : t("sidebarTop.countHidden", { count })}</span>
      <Button kind="link" onClick={onShowAll}>
        {t("sidebarTop.showAll")}
      </Button>
    </div>
  );
}
