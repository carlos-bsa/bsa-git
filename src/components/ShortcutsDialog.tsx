import { useState } from "react";
import { isMac } from "../lib/platform";
import { Dialog } from "./Dialog";
import { t } from "../i18n";

/** Keys pressed together, as keycaps, like ["Ctrl", "Shift", "R"]; or a word for the mouse, like "Double-click". */
type Keys = string[];
interface Shortcut {
  /** Any of these (alternatives), each a set of keys pressed together. */
  keys: Keys[];
  /** What the mouse does it on, after the keys: "a branch label". */
  on?: string;
  /** Between the alternatives: "or" for two, nothing for more, unless it says ("…" for a range). */
  join?: string;
  what: string;
}
interface Group {
  name: string;
  items: Shortcut[];
}

const MOD = isMac ? "⌘" : "Ctrl";
const SHIFT = isMac ? "⇧" : "Shift";
const ALT = isMac ? "⌥" : "Alt";
const CTRL = isMac ? "⌃" : "Ctrl";
/** Shift with the main modifier, in the platform's order: ⇧⌘R on a Mac, Ctrl+Shift+R elsewhere. */
const shifted = (key: string): Keys => (isMac ? [SHIFT, MOD, key] : [MOD, SHIFT, key]);

/** The shortcuts, in groups of what they're for. */
const GROUPS: Group[] = [
  {
    name: t("shortcutsDialog.anywhere"),
    items: [
      { keys: [[MOD, "K"]], what: t("shortcutsDialog.commandPalette") },
      { keys: [[MOD, "F"]], what: t("shortcutsDialog.searchCommitsEnterShiftEnterThe") },
      { keys: [[MOD, "G"]], what: t("shortcutsDialog.goToACommitByIts") },
      { keys: [[MOD, "O"]], what: t("shortcutsDialog.openARepository") },
      { keys: [[MOD, ","]], what: t("common.settings") },
      { keys: [[MOD, "R"], ["F5"]], what: t("common.refresh") },
      { keys: [[MOD, "+"], [MOD, "−"], [MOD, "0"]], what: t("shortcutsDialog.zoomInZoomOutActualSize") },
      { keys: [["?"]], what: t("shortcutsDialog.thisList") },
    ],
  },
  {
    name: t("shortcutsDialog.tabs"),
    items: [
      { keys: [[MOD, "T"]], what: t("shortcutsDialog.newTabOpenCloneOrCreate") },
      { keys: [[MOD, "W"]], what: t("shortcutsDialog.closeTheTab") },
      { keys: [shifted("R")], what: t("shortcutsDialog.reopenTheTabClosedLastIn") },
      { keys: [[MOD, "1"], [MOD, "9"]], join: "…", what: t("shortcutsDialog.switchToATabTheFirst") },
      { keys: [[CTRL, SHIFT, "PgUp"], [CTRL, SHIFT, "PgDn"]], what: t("shortcutsDialog.moveTheTabLeftOrRight") },
      { keys: [[MOD, ALT, "1"], [MOD, ALT, "9"]], join: "…", what: t("shortcutsDialog.switchToAWorkspaceTheFirst") },
    ],
  },
  {
    name: t("shortcutsDialog.panels"),
    items: [
      { keys: [[MOD, "B"]], what: t("shortcutsDialog.theBranchSidebar") },
      { keys: [shifted("L")], what: t("shortcutsDialog.theActivityLogTheGitCommands") },
      { keys: [shifted("T")], what: t("shortcutsDialog.teamActivityWhosBeenWorkingOn") },
      { keys: [shifted("O")], what: t("shortcutsDialog.viewOptionsThemeGraphColumnsRows") },
      { keys: [["Esc"]], what: t("shortcutsDialog.stopHighlightingClearTheSelectionClose") },
    ],
  },
  {
    name: t("shortcutsDialog.commitsAndChanges"),
    items: [
      { keys: [["↑"], ["↓"], ["PgUp"], ["PgDn"], ["Home"], ["End"]], what: t("shortcutsDialog.moveThroughCommits") },
      { keys: [[SHIFT, "↑"], [SHIFT, "↓"]], what: t("shortcutsDialog.selectARangeOfCommitsOr") },
      { keys: [[MOD, "click"]], what: t("shortcutsDialog.addACommitToTheSelection") },
      { keys: [[MOD, "Enter"]], what: t("shortcutsDialog.commitInTheCommitMessageBox") },
      { keys: [["Enter"]], what: t("shortcutsDialog.showAChangedFilesChanges") },
      { keys: [["["], ["]"]], what: t("shortcutsDialog.thePreviousOrNextFilesChanges") },
      { keys: [[ALT, "↑"], [ALT, "↓"]], what: t("shortcutsDialog.inAFilesChangesTheSame") },
    ],
  },
  {
    name: t("shortcutsDialog.withTheMouse"),
    items: [
      { keys: [["Double-click"]], on: t("shortcutsDialog.aBranchLabel"), what: t("shortcutsDialog.checkOutTheBranch") },
      { keys: [[ALT, "click"]], on: t("shortcutsDialog.aBranchLabel"), what: t("shortcutsDialog.highlightTheBranchsHistory") },
      { keys: [["Drag"]], on: t("shortcutsDialog.aBranchLabelOntoACommit"), what: t("shortcutsDialog.mergeOrRebase") },
      { keys: [["Drag"]], on: t("shortcutsDialog.aCommitOntoABranchLabel"), what: t("shortcutsDialog.cherryPickItOntoThatBranch") },
      { keys: [["Click"]], on: t("shortcutsDialog.aCommitsCiDot"), what: t("shortcutsDialog.itsChecksEachRunAsA") },
      { keys: [["Right-click"]], on: t("shortcutsDialog.theColumnHeadings"), what: t("shortcutsDialog.chooseTheColumnsAndHowDates") },
    ],
  },
  {
    name: t("shortcutsDialog.menusAndLists"),
    items: [
      ...(isMac ? [] : [{ keys: [["F10"]], what: t("shortcutsDialog.theMenuBarMoveBetweenIts") }]),
      { keys: [["↑"], ["↓"], ["Home"], ["End"]], what: t("shortcutsDialog.moveThroughAMenuOrPress") },
      { keys: [["←"], ["→"]], what: t("shortcutsDialog.moveBetweenTabsOnATab") },
      { keys: [["↑"], ["↓"]], what: t("shortcutsDialog.moveThroughTheSidebarFoldAnd") },
    ],
  },
];

/** A shortcut's keys, as keycaps: each set together joined by nothing (on a Mac) or "+", sets apart by a slash. */
function KeyCaps({ shortcut }: { shortcut: Shortcut }) {
  return (
    <span className="key-caps">
      {shortcut.keys.map((set, index) => (
        <span key={index} className="key-set">
          {index > 0 && (shortcut.join ?? (shortcut.keys.length === 2 ? t("shortcutsDialog.or") : "")) && <span className="key-or">{shortcut.join ?? t("shortcutsDialog.or")}</span>}
          {set.map((key, at) => (
            <kbd key={at} className={key.length > 3 && /[a-z]/.test(key) ? "word" : undefined}>
              <span className="chip-text">{key}</span>
            </kbd>
          ))}
        </span>
      ))}
      {shortcut.on && <span className="key-on">{shortcut.on}</span>}
    </span>
  );
}

/** Whether a shortcut has every word typed, in what it does, what it's done on, or its keys. */
function matches(shortcut: Shortcut, words: string[]): boolean {
  const text = `${shortcut.what} ${shortcut.on ?? ""} ${shortcut.keys.flat().join(" ")}`.toLowerCase();
  return words.every((word) => text.includes(word));
}

/**
 * The keyboard shortcuts, in groups, each with its keys as keycaps. A search at the top
 * narrows them to what has the words typed, in every group; the groups down the side show
 * one at a time, or all. The window is never taller than the app's: its list scrolls inside.
 */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<string | null>(null);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Typing searches every group, whichever is chosen.
  const shown = GROUPS.map((group) => ({ ...group, items: group.items.filter((shortcut) => matches(shortcut, words)) })).filter(
    (group) => group.items.length > 0 && (words.length > 0 || !only || group.name === only),
  );
  return (
    <Dialog title={t("shortcutsDialog.keyboardShortcuts")} className="shortcuts-window" closable onCancel={onClose} buttons={null}>
      <input
        className="text-input shortcuts-find"
        placeholder={t("shortcutsDialog.findAShortcutLikeTabOr")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        autoFocus
        aria-label={t("shortcutsDialog.findAShortcut")}
      />
      <div className="shortcuts-split">
        <nav className="shortcuts-nav" aria-label={t("shortcutsDialog.groupsOfShortcuts")}>
          {[null, ...GROUPS.map((group) => group.name)].map((name) => (
            <button key={name ?? "all"} className={!words.length && only === name ? "on" : undefined} aria-pressed={!words.length && only === name} onClick={() => setOnly(name)}>
              <span className="button-label">{name ?? t("shortcutsDialog.all")}</span>
            </button>
          ))}
        </nav>
        {/* Focusable, so the list can be scrolled from the keyboard when it's taller than the window. */}
        <div className="shortcuts-body" tabIndex={0} role="region" aria-label={t("shortcutsDialog.theShortcuts")}>
          {shown.map((group) => (
            <section key={group.name} className="shortcuts-group">
              <h3>{group.name}</h3>
              {group.items.map((shortcut) => (
                <div key={shortcut.what} className="shortcut-row">
                  <span className="shortcut-what">{shortcut.what}</span>
                  <KeyCaps shortcut={shortcut} />
                </div>
              ))}
            </section>
          ))}
          {shown.length === 0 && <p className="shortcuts-none">{t("shortcutsDialog.noShortcutHasQuery", { query: query.trim() })}</p>}
        </div>
      </div>
    </Dialog>
  );
}
