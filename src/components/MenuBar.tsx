import type { MenuItem } from "./ContextMenu";
import type { MenuId } from "../app/appMenus";
import { t } from "../i18n";

export interface AppMenu {
  id: MenuId;
  label: string;
  items: MenuItem[];
}

interface Props {
  menus: AppMenu[];
  /** Open `menu`'s items under `anchor`. */
  onOpen: (menu: AppMenu, anchor: HTMLElement) => void;
}

/** The File, View, Repository and Help menus, in the tab bar (on Windows and Linux; macOS uses its own menu bar). */
export function MenuBar({ menus, onOpen }: Props) {
  return (
    <nav className="menu-bar" aria-label={t("menuBar.menu")}>
      {menus.map((menu) => (
        <button
          key={menu.id}
          className="menu-bar-item"
          data-tour={`menu-${menu.id}`}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            onOpen(menu, event.currentTarget);
          }}
        >
          <span className="button-label">{menu.label}</span>
        </button>
      ))}
    </nav>
  );
}
