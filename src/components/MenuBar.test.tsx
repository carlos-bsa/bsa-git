import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MENU_IDS } from "../app/appMenus";
import { MenuBar } from "./MenuBar";

describe("the menu bar", () => {
  it("names each menu for the tours by its id, whatever its title is in the language in use", () => {
    const titles = { file: "Fichier", view: "Affichage", repository: "仓库", help: "Aide" };
    const html = renderToStaticMarkup(<MenuBar menus={MENU_IDS.map((id) => ({ id, label: titles[id], items: [] }))} onOpen={() => {}} />);
    for (const id of MENU_IDS) expect(html).toContain(`data-tour="menu-${id}"`);
    expect(html).toContain("仓库");
  });
});
