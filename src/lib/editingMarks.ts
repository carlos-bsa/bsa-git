// A commit whose contents are being edited, and the commits after it, for their rows in the list.
import { createContext } from "react";
import type { EditingCommit } from "../api";

/** The edited commit as it was, or one of the commits after it, made again when it's saved. */
export type EditingMark = "asItWas" | "madeAgain";

export interface EditingMarks {
  /** The commit being edited: its summary shows on the uncommitted changes' row. */
  editing: EditingCommit | null;
  byId: Map<string, EditingMark>;
}

export const EditingMarksContext = createContext<EditingMarks>({ editing: null, byId: new Map() });

/** The marks while `editing` is edited (none when nothing is). */
export function editingMarks(editing: EditingCommit | null | undefined): EditingMarks {
  const byId = new Map<string, EditingMark>();
  if (!editing) return { editing: null, byId };
  byId.set(editing.id, "asItWas");
  for (const id of editing.later) byId.set(id, "madeAgain");
  return { editing, byId };
}
