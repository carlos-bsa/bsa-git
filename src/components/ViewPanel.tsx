import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { ACCENTS, CI_DOTS, CURVE_STYLES, DEFAULT_APPEARANCE, LANE_PALETTES, type Appearance, type CiDots, type CurveStyle, type LanePaletteName, type Theme, type ThemeChoice } from "../lib/appearance";
import type { ColumnOptions } from "./CommitList";
import { hang, hangsFrom, JOINT_GAP, snap, type Box } from "../lib/joint";
import { CheckIcon, GearIcon } from "./Icons";
import { cornerOf, Joint, jointCorners, useJoinedButton } from "./Joint";
import { Switch } from "./ui/Switch";
import { t } from "../i18n";

interface Props {
  /**
   * The View button: it opens under it, lined up with it, whether from a click on it or the
   * keyboard (and a click on it closes it).
   */
  anchor: RefObject<HTMLElement | null>;
  theme: Theme;
  appearance: Partial<Appearance>;
  setAppearance: (value: Partial<Appearance>) => void;
  columns: ColumnOptions;
  setColumns: (value: ColumnOptions) => void;
  dense: boolean;
  setDense: (value: boolean) => void;
  daySeparators: boolean;
  setDaySeparators: (value: boolean) => void;
  sidebarOpen: boolean;
  setSidebarOpen: (value: boolean) => void;
  onSettings: () => void;
  onClose: () => void;
}

const THEMES: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: t("viewPanel.system") },
  { value: "light", label: t("viewPanel.light") },
  { value: "dark", label: t("viewPanel.dark") },
];

const BENDS: Record<CurveStyle, string> = { mixed: t("viewPanel.mixed"), round: t("viewPanel.round"), smooth: t("viewPanel.smooth"), tight: t("viewPanel.tight"), sweep: t("viewPanel.sweep") };

/** How a dot on the graph shows its checks (Settings → Appearance shows each). */
const CI_DOT_NAMES: Record<CiDots, string> = { beside: t("viewPanel.beside"), ringed: t("viewPanel.ringed"), halo: t("viewPanel.halo"), filled: t("viewPanel.filled") };

/** One of a few choices, as a row of buttons. */
function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <div className="diff-switch view-segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} className={value === option.value ? "selected" : undefined} aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          <span className="button-label">{option.label}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * How the window looks, from the View button at the end of the column headings, the View
 * menu or the keyboard (⇧⌘O, Ctrl+Shift+O): the things you change most (the theme and
 * accent, how the graph draws, which columns and how tall the rows are), each a click away
 * and seen straight away. The rest is in Settings → Appearance.
 */
export function ViewPanel(props: Props) {
  const { appearance, setAppearance } = props;
  const look = { ...DEFAULT_APPEARANCE, ...appearance };
  const change = (value: Partial<Appearance>) => setAppearance({ ...appearance, ...value });
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  /** Its button, which it hangs from, joined to it. */
  const [button, setButton] = useState<{ box: Box; radius: number } | null>(null);
  // Hanging from the button, joined to it, inside the window: from a button in the window's
  // right half, its right edge on the button's; from one in the left half, its left edge on the
  // button's. No taller than the room under the button (in a small window it scrolls), and
  // placed again when the window is resized.
  const { onClose, anchor } = props;
  useLayoutEffect(() => {
    // Without its button (the commit list isn't showing), there's nothing to open under.
    if (!anchor.current) return onClose();
    const placeIt = () => {
      if (!anchor.current) return;
      const width = panel.current?.offsetWidth ?? 340;
      const box = snap(anchor.current.getBoundingClientRect());
      const left = hang(box, width, window.innerWidth, box.left + box.right > window.innerWidth ? "right" : "left", 8);
      const top = box.bottom + JOINT_GAP;
      setPlace({ left, top, width, maxHeight: window.innerHeight - top - 8 });
      setButton({ box, radius: cornerOf(anchor.current) });
    };
    placeIt();
    window.addEventListener("resize", placeIt);
    return () => window.removeEventListener("resize", placeIt);
  }, [anchor, onClose]);
  // The focus goes into it, and back to where it was when it closes: the View button, or
  // what had it when the shortcut opened it. On a Mac a click doesn't give a button the focus,
  // so after one there's nothing to go back to but the page: then it's the View button too.
  useEffect(() => {
    const active = document.activeElement;
    const before = active instanceof HTMLElement && active !== document.body ? active : anchor.current;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    return () => before?.focus();
  }, [anchor]);
  // A click outside, or Esc, closes it. (A click on its button closes it too, as the button's own.)
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [onClose, anchor]);
  const palettes = Object.keys(LANE_PALETTES) as LanePaletteName[];
  const column = (key: "author" | "date" | "sha" | "checks", label: string) => {
    const on = props.columns[key] !== false;
    return (
      <button key={key} className={`view-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => props.setColumns({ ...props.columns, [key]: !on })}>
        {on && <CheckIcon size={11} />}
        <span className="button-label">{label}</span>
      </button>
    );
  };
  const at = place ?? { left: 0, top: 0, width: 0 };
  useJoinedButton(anchor, "panel", button !== null && hangsFrom(button.box, at.top));
  const style: CSSProperties = place ? { left: place.left, top: place.top, maxHeight: place.maxHeight, ...jointCorners(button?.box ?? null, at) } : { visibility: "hidden" };
  return (
    <>
      <div ref={panel} className="view-panel" style={style} role="dialog" aria-label={t("common.view")}>
        <section>
          <h3>{t("viewPanel.look")}</h3>
          <div className="view-row">
            <span>{t("viewPanel.theme")}</span>
            <Segmented label={t("viewPanel.theme")} value={look.theme} options={THEMES} onChange={(theme) => change({ theme })} />
          </div>
          <div className="view-row">
            <span>{t("viewPanel.accent")}</span>
            <div className="view-accents" role="group" aria-label={t("viewPanel.accentColour")}>
              {ACCENTS.slice(0, 8).map((accent) => (
                <button
                  key={accent.color}
                  className={`view-accent${look.accent === accent.color ? " on" : ""}`}
                  aria-pressed={look.accent === accent.color}
                  aria-label={accent.name}
                  title={accent.name}
                  style={{ background: t("viewPanel.linearGradient135degColorEnd", { color: accent.color, end: accent.end }) }}
                  onClick={() => change({ accent: accent.color })}
                />
              ))}
            </div>
          </div>
        </section>
        <section>
          <h3>{t("common.graph")}</h3>
          <div className="view-row">
            <span>{t("viewPanel.commitsAs")}</span>
            <Segmented
              label={t("viewPanel.commitsAs")}
              value={look.nodes}
              options={[
                { value: "authors", label: t("viewPanel.pictures") },
                { value: "dots", label: t("viewPanel.dots") },
              ]}
              onChange={(nodes) => change({ nodes })}
            />
          </div>
          <div className="view-row">
            <span>{t("common.checks")}</span>
            <Segmented label={t("viewPanel.checksOnDots")} value={look.ciDots} options={CI_DOTS.map((value) => ({ value, label: CI_DOT_NAMES[value] }))} onChange={(ciDots) => change({ ciDots })} />
          </div>
          <div className="view-row">
            <span>{t("viewPanel.linesBend")}</span>
            <Segmented label={t("viewPanel.linesBend")} value={look.curves} options={CURVE_STYLES.slice(0, 3).map((value) => ({ value, label: BENDS[value] }))} onChange={(curves) => change({ curves })} />
          </div>
          <div className="view-row">
            <span>{t("common.branches")}</span>
            <Segmented
              label={t("common.branchColours")}
              value={look.branchColours}
              options={[
                { value: "own", label: t("viewPanel.ownColours") },
                { value: "kinds", label: t("viewPanel.byKind") },
              ]}
              onChange={(branchColours) => change({ branchColours })}
            />
          </div>
          {look.branchColours === "own" && (
            <div className="view-row">
              <span>{t("viewPanel.colours")}</span>
              <div className="view-palettes" role="group" aria-label={t("viewPanel.laneColours")}>
                {palettes.map((name) => (
                  <button key={name} className={`view-palette${look.lanes === name ? " on" : ""}`} aria-pressed={look.lanes === name} title={name} onClick={() => change({ lanes: name })}>
                    {LANE_PALETTES[name][props.theme].slice(0, 5).map((color) => (
                      <span key={color} style={{ background: color }} />
                    ))}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
        <section>
          <h3>{t("viewPanel.commitList")}</h3>
          <div className="view-row">
            <span>{t("viewPanel.columns")}</span>
            <div className="view-chips">
              {column("author", t("common.author"))}
              {column("date", t("common.date"))}
              {column("sha", "SHA")}
              {column("checks", "CI")}
            </div>
          </div>
          <div className="view-row">
            <span>{t("viewPanel.branchLabels")}</span>
            <Segmented
              label={t("viewPanel.branchLabels")}
              value={props.columns.labels ?? "column"}
              options={[
                { value: "column", label: t("viewPanel.inAColumn") },
                { value: "message", label: t("viewPanel.besideTheMessage") },
              ]}
              onChange={(labels) => props.setColumns({ ...props.columns, labels })}
            />
          </div>
          <div className="view-row">
            <span>{t("viewPanel.rows")}</span>
            <Segmented
              label={t("viewPanel.rows")}
              value={props.dense ? "compact" : "roomy"}
              options={[
                { value: "roomy", label: t("viewPanel.roomy") },
                { value: "compact", label: t("viewPanel.compact") },
              ]}
              onChange={(rows) => props.setDense(rows === "compact")}
            />
          </div>
          <label className="view-row view-switch">
            <span>{t("common.daySeparators")}</span>
            <Switch label={t("common.daySeparators")} on={props.daySeparators} onChange={props.setDaySeparators} />
          </label>
          <label className="view-row view-switch">
            <span>{t("viewPanel.branchesSidebar")}</span>
            <Switch label={t("viewPanel.branchesSidebar")} on={props.sidebarOpen} onChange={props.setSidebarOpen} />
          </label>
        </section>
        <button
          className="view-more"
          onClick={() => {
            props.onClose();
            props.onSettings();
          }}
        >
          <GearIcon size={13} />
          <span className="button-label">{t("viewPanel.moreInSettings")}</span>
        </button>
      </div>
      {button && place && <Joint button={button.box} radius={button.radius} panel={at} fill="panel" />}
    </>
  );
}
