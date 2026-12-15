import { describe, expect, it } from "vitest";
import type { EditingCommit } from "../api";
import { editingMarks } from "./editingMarks";

const editing: EditingCommit = {
  id: "c2",
  message: "Fix the counter",
  authorName: "Lena Fischer",
  authorEmail: "lena@example.com",
  time: 0,
  tip: "c4",
  later: ["c3", "c4"],
};

describe("editingMarks", () => {
  it("marks the commit as it was and the ones made again after it", () => {
    const marks = editingMarks(editing);
    expect(marks.editing).toBe(editing);
    expect([...marks.byId]).toEqual([
      ["c2", "asItWas"],
      ["c3", "madeAgain"],
      ["c4", "madeAgain"],
    ]);
  });

  it("marks nothing while nothing is edited", () => {
    expect(editingMarks(null)).toEqual({ editing: null, byId: new Map() });
  });
});
