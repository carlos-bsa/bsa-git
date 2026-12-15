import { CreatePullRequestDialog } from "../components/CreatePullRequestDialog";
import { BisectDialog } from "../components/BisectDialog";
import { ancestors, countMissing, goodChoices } from "../lib/graph";
import { shortId } from "../lib/format";
import { openInBrowser, webRemote } from "../lib/weblinks";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DeleteBranchDialog, DeleteRemoteBranchDialog } from "../components/DeleteBranchDialogs";
import { ForcePushDialog } from "../components/ForcePushDialog";
import { ChooseUpstreamDialog } from "../components/ChooseUpstreamDialog";
import { PushBranchesDialog } from "../components/PushBranchesDialog";
import { KeepRememberedDialog } from "../components/KeepRememberedDialog";
import { TakeUpstreamDialog } from "../components/TakeUpstreamDialog";
import { PushTagsDialog } from "../components/PushTagsDialog";
import { InteractiveRebaseDialog } from "../components/InteractiveRebaseDialog";
import { PruneLfsDialog } from "../components/LfsCleanup";
import { NewBranchDialog } from "../components/NewBranchDialog";
import { NewWorktreeDialog } from "../components/NewWorktreeDialog";
import { PruneDialog } from "../components/PruneDialog";
import { ApplyPatchDialog } from "../components/ApplyPatchDialog";
import { RecoverDialog } from "../components/RecoverDialog";
import { RenameBranchDialog } from "../components/RenameBranchDialog";
import { ResetDialog } from "../components/ResetDialog";
import { RestoreDialog } from "../components/RestoreDialog";
import { ProtectedActionDialog } from "../components/Safety";
import { IgnoreReasonDialog } from "../components/IgnoreReasonDialog";
import { ReleaseNotesDialog } from "../components/ReleaseNotesDialog";
import { RepoSizeDialog } from "../components/RepoSizeDialog";
import { ProjectSetupDialog } from "../components/ProjectSetupDialog";
import { SplitCommitDialog } from "../components/SplitCommitDialog";
import { StashDialog } from "../components/StashDialog";
import { ShelvesDialog } from "../components/ShelvesDialog";
import { LocalHistoryDialog } from "../components/LocalHistoryDialog";
import { TagDialog } from "../components/TagDialog";
import { GoToCommitDialog } from "../components/GoToCommitDialog";
import { baseName } from "../lib/paths";
import { labelledRows } from "../lib/refs";
import { deleteAnyway, splitRemoteBranch, type OpenDialog } from "../menus";
import type { CommitRow } from "../api";
import { useOpenRepository } from "./OpenRepository";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** The dialogs shown elsewhere: cloning on the start screen, and a repository's settings in RepositoryView. */
type Elsewhere = "clone" | "repoSettings";
type Kind = Exclude<NonNullable<OpenDialog>["kind"], Elsewhere>;
/** What a dialog over the repository is given: which it is, and what it was opened with. */
type Shown<K extends Kind> = { dialog: Extract<NonNullable<OpenDialog>, { kind: K }> };

function GoToCommit(_: Shown<"goToCommit">) {
  const { closeDialog, goTo, snapshot } = useOpenRepository();
  return (
    <GoToCommitDialog
      repoPath={snapshot.path}
      onCancel={() => closeDialog()}
      onFound={(id) => {
        closeDialog();
        goTo(id);
      }}
    />
  );
}

function Bisect({ dialog }: Shown<"bisect">) {
  const { act, byId, closeDialog, snapshot } = useOpenRepository();
  const head = snapshot.headCommit;
  if (!head) return null;
  const before = ancestors(head, byId);
  return (
    <BisectDialog
      good={dialog.good ?? goodChoices(head, byId)}
      bad={{ id: head, label: snapshot.headBranch ?? shortId(head), summary: byId.get(head)?.summary ?? "" }}
      between={(good) => countMissing(before, ancestors(good.id, byId))}
      onCancel={closeDialog}
      onStart={(good) => {
        closeDialog();
        act({ kind: "bisectStart", bad: head, good: good.id });
      }}
    />
  );
}

function CreatePullRequest({ dialog }: Shown<"createPullRequest">) {
  const { closeDialog, push, requestCreated, signIn, snapshot } = useOpenRepository();
  return (
    <CreatePullRequestDialog
      repoPath={snapshot.path}
      branch={dialog.branch}
      local={dialog.local}
      checkedOut={dialog.local !== null && dialog.local === snapshot.headBranch}
      browserUrl={dialog.url}
      onCancel={closeDialog}
      onCreated={requestCreated}
      openUrl={openInBrowser}
      push={push}
      signIn={signIn}
    />
  );
}

function Reset({ dialog }: Shown<"reset">) {
  const { act, closeDialog, finished, protectedHead, select, snapshot } = useOpenRepository();
  return (
    <ResetDialog
      snapshot={snapshot}
      target={dialog.target}
      protectedName={dialog.target.id === snapshot.headCommit ? null : protectedHead}
      onCancel={() => closeDialog()}
      onDiscardAll={() => {
        closeDialog();
        act({ kind: "discardAll" });
      }}
      onDone={(message) => {
        const before = snapshot.headCommit;
        if (dialog.target.id !== before) select(dialog.target.id);
        finished(message, before && dialog.target.id !== before ? { kind: "resetHard", id: before } : undefined);
      }}
    />
  );
}

function NewBranch({ dialog }: Shown<"newBranch">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <NewBranchDialog
      repoPath={snapshot.path}
      target={dialog.target}
      from={dialog.from}
      canCheckout={!snapshot.bare}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message)}
    />
  );
}

function Tag({ dialog }: Shown<"tag">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <TagDialog
      repoPath={snapshot.path}
      target={dialog.target}
      remote={snapshot.remotes.includes("origin") ? "origin" : (snapshot.remotes[0] ?? null)}
      onCancel={() => closeDialog()}
      onDone={(message, name) => finished(message, { kind: "deleteTag", name })}
    />
  );
}

function InteractiveRebase({ dialog }: Shown<"interactiveRebase">) {
  const { act, branchLabel, closeDialog, loadDetails } = useOpenRepository();
  return (
    <InteractiveRebaseDialog
      branch={branchLabel}
      onto={dialog.onto}
      commits={dialog.commits}
      loadDetails={loadDetails}
      onCancel={() => closeDialog()}
      onStart={(steps) => {
        closeDialog();
        act({ kind: "interactiveRebase", onto: dialog.onto.id, steps });
      }}
    />
  );
}

function IgnoreReason({ dialog }: Shown<"ignoreReason">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <IgnoreReasonDialog repoPath={snapshot.path} file={dialog.file} canChange={!snapshot.bare} onClose={() => closeDialog()} run={(action) => act(action)} />
  );
}

function LocalHistory({ dialog }: Shown<"localHistory">) {
  const { act, closeDialog, openSettings, snapshot } = useOpenRepository();
  return (
    <LocalHistoryDialog
      repoPath={snapshot.path}
      file={dialog.file}
      canChange={!snapshot.bare}
      run={(action) => act(action)}
      onOpenSettings={() => openSettings("Local history")}
      onClose={() => closeDialog()}
    />
  );
}

function Shelves({ dialog }: Shown<"shelves">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <ShelvesDialog
      repoPath={snapshot.path}
      status={snapshot.bare ? null : snapshot.worktree}
      paths={dialog.paths}
      head={snapshot.headCommit}
      canChange={!snapshot.bare}
      run={async (action) => Boolean(await act(action))}
      onClose={() => closeDialog()}
    />
  );
}

function ProjectSetup(_: Shown<"projectSetup">) {
  const { act, closeDialog, openDialog, snapshot } = useOpenRepository();
  return (
    <ProjectSetupDialog
      repoPath={snapshot.path}
      canChange={!snapshot.bare}
      run={async (action) => act(action, { quiet: true })}
      onOpenSize={() => openDialog({ kind: "repoSize" })}
      onClose={() => closeDialog()}
    />
  );
}

function RepoSize(_: Shown<"repoSize">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <RepoSizeDialog
      repoPath={snapshot.path}
      canChange={!snapshot.bare}
      branch={snapshot.headBranch}
      onClose={() => closeDialog()}
      run={(action) => act(action)}
    />
  );
}

function ReleaseNotes({ dialog }: Shown<"releaseNotes">) {
  const { closeDialog, notify, snapshot } = useOpenRepository();
  return (
    <ReleaseNotesDialog
      repoPath={snapshot.path}
      tag={dialog.tag}
      site={(() => {
        const remote = webRemote(snapshot);
        return remote?.host === "github" ? "GitHub" : remote?.host === "gitlab" ? "GitLab" : null;
      })()}
      onClose={() => closeDialog()}
      notify={notify}
      openUrl={openInBrowser}
    />
  );
}

function SplitCommit({ dialog }: Shown<"splitCommit">) {
  const { act, closeDialog, loadDetails } = useOpenRepository();
  return (
    <SplitCommitDialog
      commit={dialog.commit}
      later={dialog.later}
      loadDetails={loadDetails}
      onCancel={() => closeDialog()}
      onSplit={(paths, first, second) => {
        closeDialog();
        act({ kind: "splitCommit", id: dialog.commit.id, paths, first, second });
      }}
    />
  );
}

function Prune(_: Shown<"prune">) {
  const { act, closeDialog, pins, protectedBranches, snapshot } = useOpenRepository();
  return (
    <PruneDialog
      repoPath={snapshot.path}
      fetchFirst={snapshot.remotes.length > 0}
      pinned={pins}
      protectedNames={protectedBranches}
      onCancel={() => closeDialog()}
      onDelete={(branches) => {
        closeDialog();
        act({ kind: "deleteBranches", branches });
      }}
    />
  );
}

function PushTags(_: Shown<"pushTags">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <PushTagsDialog
      repoPath={snapshot.path}
      onCancel={() => closeDialog()}
      onPush={(names, remote) => {
        closeDialog();
        act({ kind: "pushTags", names, remote });
      }}
    />
  );
}

function PushBranches(_: Shown<"pushBranches">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <PushBranchesDialog
      repoPath={snapshot.path}
      onCancel={() => closeDialog()}
      onPush={(names, remote, remembered) => {
        closeDialog();
        act({ kind: "pushBranches", names, remote, remembered });
      }}
    />
  );
}

function KeepRemembered(_: Shown<"keepRemembered">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <KeepRememberedDialog
      repoPath={snapshot.path}
      onCancel={() => closeDialog()}
      onKeep={(references) => {
        closeDialog();
        act({ kind: "keepRemembered", references });
      }}
      onForget={(references) => {
        closeDialog();
        act({ kind: "forgetRemembered", references });
      }}
    />
  );
}

function TakeUpstream({ dialog }: Shown<"takeUpstream">) {
  const { act, closeDialog, showRewrite } = useOpenRepository();
  const { found, checkout } = dialog;
  return (
    <TakeUpstreamDialog
      found={found}
      onCancel={closeDialog}
      onKeepMine={() => {
        closeDialog();
        // Opened by a double-click on the remote branch: check the branch out, as it is.
        if (checkout && !found.current) act({ kind: "checkoutBranch", name: found.branch });
      }}
      onTake={(keep) => {
        closeDialog();
        act({ kind: "takeUpstream", branch: found.branch, from: found.from, to: found.to, keep, checkout: checkout && !found.current });
      }}
      onShowChanges={() => {
        closeDialog();
        showRewrite(found.upstream);
      }}
    />
  );
}

function Restore(_: Shown<"restore">) {
  const { act, closeDialog, snapshot } = useOpenRepository();
  return (
    <RestoreDialog
      repoPath={snapshot.path}
      onCancel={() => closeDialog()}
      onRestore={(backup) => {
        closeDialog();
        act({ kind: "restoreBackup", reference: backup.reference }, { quiet: false });
      }}
    />
  );
}

function ProtectedAction({ dialog }: Shown<"protectedAction">) {
  const { act, closeDialog } = useOpenRepository();
  return (
    <ProtectedActionDialog
      branch={dialog.branch}
      title={t("dialogs.rewriteBranch", { branch: dialog.branch })}
      explanation={t("dialogs.whatRewritesBranchSHistoryHow", { what: dialog.rewrite.what, branch: dialog.branch, how: dialog.rewrite.how })}
      confirmLabel={dialog.rewrite.confirm}
      onCancel={() => closeDialog()}
      onConfirm={() => {
        closeDialog();
        act(dialog.action, { confirmed: true });
      }}
    />
  );
}

function ChooseUpstream({ dialog }: Shown<"chooseUpstream">) {
  const { act, closeDialog, localBranches, snapshot } = useOpenRepository();
  return (
    <ChooseUpstreamDialog
      repoPath={snapshot.path}
      branch={dialog.branch}
      localBranches={localBranches}
      onCancel={() => closeDialog()}
      onChoose={(action) => {
        closeDialog();
        act(action);
      }}
    />
  );
}

function ForcePush({ dialog }: Shown<"forcePush">) {
  const { act, closeDialog, protectedHead, snapshot } = useOpenRepository();
  return (
    <ForcePushDialog
      snapshot={snapshot}
      reason={dialog.reason}
      overwrite={dialog.overwrite}
      protectedName={protectedHead}
      onCancel={() => closeDialog()}
      onPush={(overwrite) => {
        closeDialog();
        act({ kind: "push", force: true, overwrite });
      }}
    />
  );
}

function Stash({ dialog }: Shown<"stash">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  if (!(snapshot.worktree)) return null;
  return (
    <StashDialog
      repoPath={snapshot.path}
      status={snapshot.worktree}
      paths={dialog.paths}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message)}
    />
  );
}

function Rename({ dialog }: Shown<"rename">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <RenameBranchDialog
      repoPath={snapshot.path}
      branch={dialog.branch}
      onCancel={() => closeDialog()}
      onDone={(message, newName) =>
        finished(message, { kind: "renameBranch", name: newName, newName: dialog.branch })
      }
    />
  );
}

function DeleteBranch({ dialog }: Shown<"deleteBranch">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <DeleteBranchDialog
      repoPath={snapshot.path}
      branch={dialog.branch}
      retryFor={deleteAnyway(dialog.branch)}
      onCancel={() => closeDialog()}
      onDone={(message) => {
        // Undo puts it back as it was, tracking the same remote branch.
        const label = labelledRows(snapshot)
          .find((commit) => commit.id === dialog.commitId)
          ?.refs.find((ref) => ref.kind === "branch" && ref.name === dialog.branch);
        const upstream = label?.upstream ? splitRemoteBranch(label.upstream, snapshot.remotes) : null;
        finished(message, {
          kind: "restoreBranches",
          branches: [
            {
              name: dialog.branch,
              id: dialog.commitId,
              remote: upstream?.remote ?? null,
              merge: upstream ? `refs/heads/${upstream.branch}` : null,
            },
          ],
        });
      }}
    />
  );
}

function DeleteRemoteBranch({ dialog }: Shown<"deleteRemoteBranch">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <DeleteRemoteBranchDialog
      repoPath={snapshot.path}
      name={dialog.name}
      remote={splitRemoteBranch(dialog.name, snapshot.remotes).remote}
      branch={splitRemoteBranch(dialog.name, snapshot.remotes).branch}
      onCancel={() => closeDialog()}
      onDone={(message) => {
        const commit = labelledRows(snapshot).find((c) => c.refs.some((ref) => ref.kind === "remote" && ref.name === dialog.name));
        finished(message, commit ? { kind: "restoreRemoteBranch", name: dialog.name, id: commit.id } : undefined);
      }}
    />
  );
}

function DeleteTag({ dialog }: Shown<"deleteTag">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.deleteTagDialogname", { dialogName: dialog.name })}
      confirmLabel={t("dialogs.deleteTag")}
      busyLabel={t("dialogs.deleting")}
      danger
      action={{ kind: "deleteTag", name: dialog.name }}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message, { kind: "restoreTag", name: dialog.name, id: dialog.restoreId })}
    >
      <p>{t("dialogs.theTagIsRemovedFromThis")}</p>
    </ConfirmDialog>
  );
}

function StopEditing({ dialog }: Shown<"stopEditing">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.stopEditingThisCommit")}
      confirmLabel={t("dialogs.stopEditing")}
      busyLabel={t("dialogs.stopping")}
      danger
      action={{ kind: "abortOperation" }}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message)}
    >
      <p>
        {tx("dialogs.summaryGoesBackToHowIt", { summary: <strong>{dialog.summary}</strong> })}
      </p>
    </ConfirmDialog>
  );
}

function DeleteRemoteTag({ dialog }: Shown<"deleteRemoteTag">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.deleteDialognameFromRemote", { dialogName: dialog.name, remote: dialog.remote })}
      confirmLabel={t("dialogs.deleteFromRemote")}
      busyLabel={t("dialogs.deleting")}
      danger
      action={{ kind: "deleteRemoteTag", name: dialog.name, remote: dialog.remote }}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message)}
    >
      <p>
        {tx("dialogs.theTagWillBeRemovedFrom", { remote: <strong>{dialog.remote}</strong> })}
      </p>
    </ConfirmDialog>
  );
}

function ForceUnlock({ dialog }: Shown<"forceUnlock">) {
  const { closeDialog, finished, locksChanged, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.unlockBasename", { baseName: baseName(dialog.lock.path) })}
      confirmLabel={t("dialogs.forceUnlock")}
      busyLabel={t("dialogs.unlocking")}
      danger
      action={{ kind: "unlockFiles", locks: [{ id: dialog.lock.id, path: dialog.lock.path }], force: true }}
      onCancel={() => closeDialog()}
      onDone={(message) => {
        finished(message);
        locksChanged();
      }}
    >
      <p>
        {tx("dialogs.boldLockedPathIfTheyreStill", { bold: <strong>{dialog.lock.owner || t("dialogs.someoneElse")}</strong>, path: <strong>{dialog.lock.path}</strong> })}
      </p>
    </ConfirmDialog>
  );
}

function ApplyPatch({ dialog }: Shown<"applyPatch">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ApplyPatchDialog repoPath={snapshot.path} file={dialog.file} branch={snapshot.headBranch} onCancel={() => closeDialog()} onDone={(message) => finished(message)} />
  );
}

function Recover(_: Shown<"recover">) {
  const { byId, closeDialog, openDialog, select, snapshot } = useOpenRepository();
  return (
    <RecoverDialog
      repoPath={snapshot.path}
      isLoaded={(id) => byId.has(id)}
      truncated={snapshot.truncated}
      onCancel={() => closeDialog()}
      onShow={(id) => {
        closeDialog();
        select(id);
      }}
      onCreateBranch={(entry) =>
        openDialog({
          kind: "newBranch",
          target: { id: entry.id, summary: entry.summary, kind: "commit", refs: [], parents: [] } as unknown as CommitRow,
        })
      }
    />
  );
}

function PruneLfs(_: Shown<"pruneLfs">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <PruneLfsDialog repoPath={snapshot.path} onCancel={() => closeDialog()} onDone={(message) => finished(message)} />
  );
}

function DropStash({ dialog }: Shown<"dropStash">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.dropDialoglabel", { dialogLabel: dialog.label })}
      confirmLabel={t("dialogs.dropStash")}
      busyLabel={t("dialogs.dropping")}
      danger
      action={{ kind: "stashDrop", index: dialog.index, id: dialog.id }}
      onCancel={() => closeDialog()}
      onDone={(message) => finished(message)}
    >
      <p>{t("dialogs.theChangesSavedInThisStash")}</p>
    </ConfirmDialog>
  );
}

function NewWorktree({ dialog }: Shown<"newWorktree">) {
  const { closeDialog, finished, localBranches, openTab, snapshot, worktrees } = useOpenRepository();
  return (
    <NewWorktreeDialog
      repoPath={snapshot.path}
      repoName={snapshot.name}
      branches={localBranches}
      worktrees={worktrees}
      branch={dialog.branch}
      start={dialog.start}
      onCancel={closeDialog}
      onDone={(message, path, openIt) => {
        finished(message);
        if (openIt) openTab(path);
      }}
    />
  );
}

function RemoveWorktree({ dialog }: Shown<"removeWorktree">) {
  const { closeDialog, finished, snapshot } = useOpenRepository();
  return (
    <ConfirmDialog
      repoPath={snapshot.path}
      title={t("dialogs.removeTheWorktreeOfValue", { value: dialog.worktree.branch ?? t("dialogs.aDetachedHead") })}
      confirmLabel={t("dialogs.removeWorktree")}
      busyLabel={t("dialogs.removing")}
      danger
      action={{ kind: "removeWorktree", path: dialog.worktree.path }}
      retryFor={(error) =>
        error.kind?.kind === "worktreeChanged"
          ? { label: t("dialogs.removeAnyway"), action: { kind: "removeWorktree", path: dialog.worktree.path, force: true } }
          : null
      }
      onCancel={closeDialog}
      onDone={(message) => finished(message)}
    >
      <p>
        {tx("dialogs.thisDeletesTheFolderPathValue", { path: <strong>{dialog.worktree.path}</strong>, value: dialog.worktree.branch ? <> {t("dialogs.theBranchBranchAndItsCommits", { branch: dialog.worktree.branch })}</> : null })}
      </p>
    </ConfirmDialog>
  );
}

/** Each dialog over a repository, by its kind. Every kind has one, or is shown elsewhere. */
const DIALOGS: { [K in Kind]: (props: Shown<K>) => React.ReactNode } = {
  goToCommit: GoToCommit,
  bisect: Bisect,
  createPullRequest: CreatePullRequest,
  reset: Reset,
  newBranch: NewBranch,
  tag: Tag,
  interactiveRebase: InteractiveRebase,
  ignoreReason: IgnoreReason,
  localHistory: LocalHistory,
  shelves: Shelves,
  projectSetup: ProjectSetup,
  repoSize: RepoSize,
  releaseNotes: ReleaseNotes,
  splitCommit: SplitCommit,
  prune: Prune,
  restore: Restore,
  protectedAction: ProtectedAction,
  chooseUpstream: ChooseUpstream,
  forcePush: ForcePush,
  stash: Stash,
  rename: Rename,
  deleteBranch: DeleteBranch,
  deleteRemoteBranch: DeleteRemoteBranch,
  deleteTag: DeleteTag,
  deleteRemoteTag: DeleteRemoteTag,
  stopEditing: StopEditing,
  pushTags: PushTags,
  pushBranches: PushBranches,
  keepRemembered: KeepRemembered,
  takeUpstream: TakeUpstream,
  forceUnlock: ForceUnlock,
  applyPatch: ApplyPatch,
  recover: Recover,
  pruneLfs: PruneLfs,
  dropStash: DropStash,
  newWorktree: NewWorktree,
  removeWorktree: RemoveWorktree,
};

/** The dialog that's open over a repository, if any. */
export function RepositoryDialogs({ dialog }: { dialog: OpenDialog }) {
  if (!dialog || dialog.kind === "clone" || dialog.kind === "repoSettings") return null;
  const Dialog = DIALOGS[dialog.kind] as (props: { dialog: typeof dialog }) => React.ReactNode;
  return <Dialog dialog={dialog} />;
}
