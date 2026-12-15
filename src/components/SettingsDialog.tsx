import { useState, type ReactNode } from "react";
import { stepFocus } from "../lib/inputMode";
import { Dialog } from "./Dialog";
import { ChevronRightIcon, CloseIcon } from "./Icons";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Switch";
import { t } from "../i18n";

/** One setting: an on/off switch, a choice, or something of its own. */
export type SettingRow =
  | { kind: "toggle"; label: string; hint?: string; value: boolean; set: (value: boolean) => void; disabled?: boolean }
  | {
      kind: "select";
      label: string;
      hint?: string;
      value: string;
      options: { value: string; label: string }[];
      set: (value: string) => void;
      disabled?: boolean;
    }
  /** `id` tells rows with the same label apart; `icon` goes before the label (an account's picture, say). */
  | { kind: "custom"; label: string; hint?: string; content: ReactNode; id?: string; icon?: ReactNode }
  /** Opens section `to`, one inside this one, as its name in the list does. */
  | { kind: "page"; label: string; hint?: string; to: string }
  /** Something of its own across the whole width, with no label beside it. */
  | { kind: "block"; label: string; content: ReactNode }
  /** Still being read: the loader, in place of the settings. */
  | { kind: "loading"; label: string };

export interface SettingsSection {
  /** What the app calls it, in English whatever the language: the others' `parent` and `to`, and what opens it. */
  id: string;
  title: string;
  /** Shown under the title in the list, like the repository's name. */
  subtitle?: string;
  icon?: ReactNode;
  /** Shown in the list under the section with this `id`, indented: part of it (Commit list under Appearance). */
  parent?: string;
  /** A line above it in the list, setting it apart (Export and import, at the end). */
  separated?: boolean;
  /** A line under the title, about the whole section. */
  intro?: string;
  rows: SettingRow[];
}

/**
 * Every setting in one place, a section at a time: the sections on the left, the chosen
 * one's settings on the right. Changes apply right away.
 */
export function SettingsDialog({
  sections,
  initial,
  title = t("common.settings"),
  onClose,
}: {
  sections: SettingsSection[];
  initial?: string;
  /** Like "Settings for notebook". */
  title?: string;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(initial ?? sections[0]?.id);
  const section = sections.find((candidate) => candidate.id === chosen) ?? sections[0];
  const parent = section?.parent ? sections.find((candidate) => candidate.id === section.parent) : undefined;
  return (
    <Dialog
      title={title}
      className="settings-window"
      onCancel={onClose}
      buttons={
        <Button kind="secondary" onClick={onClose} autoFocus>
          {t("common.done")}
        </Button>
      }
    >
      <div className="settings">
        <nav className="settings-nav" role="tablist" aria-orientation="vertical" aria-label={t("settingsDialog.settingsSections")}>
          {sections.map((candidate, index) => {
            const selected = candidate === section;
            // A section inside another: lines join it to that one (the last one ends them).
            const sub = candidate.parent
              ? ` sub${sections[index - 1]?.parent !== candidate.parent ? " first" : ""}${sections[index + 1]?.parent !== candidate.parent ? " last" : ""}`
              : "";
            return [
              candidate.separated && <div key={`${candidate.id}-line`} className="settings-nav-line" role="presentation" />,
              <button
                key={candidate.id}
                role="tab"
                id={`settings-tab-${candidate.id}`}
                aria-selected={selected}
                aria-controls="settings-panel"
                tabIndex={selected ? 0 : -1}
                className={`settings-tab${selected ? " selected" : ""}${sub}`}
                onClick={() => setChosen(candidate.id)}
                onKeyDown={(event) => {
                  // ↑ ↓ Home End move between the sections, showing each.
                  const tabs = [...event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>("[role=tab]")];
                  const next = stepFocus(tabs, event.currentTarget, event.key === "ArrowLeft" || event.key === "ArrowRight" ? "" : event.key);
                  if (!next) return;
                  event.preventDefault();
                  next.focus();
                  next.click();
                }}
              >
                <span className="settings-tab-icon">{candidate.icon}</span>
                <span className="settings-tab-text">
                  <span>{candidate.title}</span>
                  {candidate.subtitle && <span className="settings-tab-subtitle">{candidate.subtitle}</span>}
                </span>
              </button>,
            ];
          })}
        </nav>
        {section && (
          <section key={section.id} className="settings-panel" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${section.id}`}>
            <h3>
              {parent && (
                <>
                  <button className="settings-panel-parent" onClick={() => setChosen(parent.id)}>
                    {parent.title}
                  </button>
                  <span className="settings-panel-crumb" aria-hidden>
                    ›
                  </span>
                </>
              )}
              {section.title}
              {section.subtitle && <span className="settings-panel-subtitle">{section.subtitle}</span>}
            </h3>
            {section.intro && <p className="settings-intro">{section.intro}</p>}
            {section.rows.map((row, index) => (
              // Rows of buttons have no label of their own: their place tells them apart.
              <SettingRowView key={(row.kind === "custom" && row.id) || row.label || `row-${index}`} row={row} onOpen={setChosen} />
            ))}
          </section>
        )}
      </div>
    </Dialog>
  );
}

/** One setting: its label and hint on the left, its control on the right. */
function SettingRowView({ row, onOpen }: { row: SettingRow; onOpen: (section: string) => void }) {
  if (row.kind === "loading") return <Loader size={56} title={row.label} />;
  if (row.kind === "block") return <div className="settings-block" aria-label={row.label}>{row.content}</div>;
  if (row.kind === "page")
    return (
      <button className="settings-row settings-page-row" onClick={() => onOpen(row.to)}>
        <span className="settings-label">
          <span>{row.label}</span>
          {row.hint && <span className="settings-hint">{row.hint}</span>}
        </span>
        <span className="settings-control" aria-hidden>
          <ChevronRightIcon size={13} />
        </span>
      </button>
    );
  return (
    <div className={`settings-row${"disabled" in row && row.disabled ? " disabled" : ""}`}>
      <div className="settings-label">
        {row.kind === "custom" && row.icon ? (
          <span className="settings-label-icon">
            {row.icon}
            <span>{row.label}</span>
          </span>
        ) : (
          <span>{row.label}</span>
        )}
        {row.hint && <span className="settings-hint">{row.hint}</span>}
      </div>
      <div className="settings-control">
        {row.kind === "toggle" ? (
          <Switch on={row.value} onChange={row.set} label={row.label} disabled={row.disabled} />
        ) : row.kind === "select" ? (
          <select className="settings-select" value={row.value} onChange={(event) => row.set(event.target.value)} disabled={row.disabled} aria-label={row.label}>
            {row.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        ) : (
          row.content
        )}
      </div>
    </div>
  );
}

/** A list of names, like protected branches, with a field to add more. */
export function NameList({ names, onChange, placeholder }: { names: string[]; onChange: (names: string[]) => void; placeholder: string }) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const name = draft.trim();
    if (name && !names.includes(name)) onChange([...names, name]);
    setDraft("");
  };
  return (
    <div className="name-list">
      {names.map((name) => (
        <span key={name} className="name-chip">
          <span className="chip-text">{name}</span>
          <button onClick={() => onChange(names.filter((other) => other !== name))} aria-label={t("settingsDialog.removeName", { name })} title={t("settingsDialog.removeName", { name })}>
            <CloseIcon size={10} />
          </button>
        </span>
      ))}
      <input
        className="name-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            add();
          }
        }}
        onBlur={add}
        placeholder={placeholder}
        spellCheck={false}
      />
    </div>
  );
}
