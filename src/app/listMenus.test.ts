import { describe, expect, it } from "vitest";
import { DEFAULT_COLUMNS, type ColumnOptions } from "../components/commitList/layout";
import { columnMenuItems } from "./listMenus";

/** The headings' menu for `options`, and what choosing its item `label` saves. */
function choose(options: ColumnOptions, label: string): ColumnOptions | null {
  let saved: ColumnOptions | null = null;
  const items = columnMenuItems(options, (value) => (saved = value), true, () => {});
  const item = items.find((entry) => "label" in entry && entry.label === label);
  if (!item || !("onSelect" in item) || !item.onSelect) throw new Error(`no "${label}" in the menu`);
  item.onSelect();
  return saved;
}

describe("the column headings' menu", () => {
  const checked = (options: ColumnOptions) =>
    columnMenuItems(options, () => {}, true, () => {})
      .filter((entry) => "label" in entry && entry.label.startsWith("Branch labels"))
      .map((entry) => ("checked" in entry ? [entry.label, entry.checked] : []));

  it("says where the branch labels are", () => {
    expect(checked(DEFAULT_COLUMNS)).toEqual([
      ["Branch labels in a column", true],
      ["Branch labels beside the message", false],
    ]);
    // Settings saved before the choice: in a column.
    expect(checked({ ...DEFAULT_COLUMNS, labels: undefined })[0]).toEqual(["Branch labels in a column", true]);
    expect(checked({ ...DEFAULT_COLUMNS, labels: "message" })).toEqual([
      ["Branch labels in a column", false],
      ["Branch labels beside the message", true],
    ]);
  });

  it("moves them, and leaves the other options as they were", () => {
    const options: ColumnOptions = { ...DEFAULT_COLUMNS, sha: false, dateFormat: "exact" };
    expect(choose(options, "Branch labels beside the message")).toEqual({ ...options, labels: "message" });
    expect(choose({ ...options, labels: "message" }, "Branch labels in a column")).toEqual({ ...options, labels: "column" });
  });

  it("keeps the columns' own items after them", () => {
    const labels = columnMenuItems(DEFAULT_COLUMNS, () => {}, true, () => {}).map((entry) => ("label" in entry ? entry.label : ""));
    expect(labels.slice(0, 3)).toEqual(["Branch labels in a column", "Branch labels beside the message", "Author"]);
  });
});
