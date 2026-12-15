import { useEffect } from "react";
import { WORKTREE_ID, type RepoSnapshot } from "../api";
import type { CommitDraft } from "../components/WorktreeDetails";
import type { Draft } from "./useDraft";

/**
 * While a commit's contents are edited, the commit box holds its message, and its changes
 * (the uncommitted ones) are shown. What was being written before is kept in the draft, so
 * it comes back once the commit is saved or given up, even after a restart.
 */
export function useEditingDraft(snapshot: RepoSnapshot, draft: Draft, select: (id: string) => void) {
  const editing = snapshot.operation?.editing ?? null;
  const id = editing?.id ?? null;
  useEffect(() => {
    const current = draft.draft;
    if (editing && current.editing?.id !== editing.id) {
      const [summary, ...rest] = editing.message.split("\n");
      const before: CommitDraft = current.editing?.before ?? current;
      draft.setDraft({ summary, description: rest.join("\n").trim(), amend: false, editing: { id: editing.id, before } });
      select(WORKTREE_ID);
    } else if (!editing && current.editing) {
      draft.setDraft(current.editing.before);
    }
    // Only when editing starts or ends (the draft switches with the repository it's for).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, snapshot.path]);
}
