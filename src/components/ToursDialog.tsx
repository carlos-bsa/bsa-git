import { useThemeColors } from "../app/useAppearance";
import { withAlpha } from "../lib/colors";
import { TOURS, type TourId } from "../lib/tours";
import { Dialog } from "./Dialog";
import { CheckIcon } from "./Icons";
import { TOUR_LOOKS } from "./TourOverlay";
import type { CSSProperties } from "react";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  /** The tours taken (finished or skipped). */
  done: TourId[];
  /** Whether tours are offered when you reach something new. */
  offered: boolean;
  setOffered: (offered: boolean) => void;
  /** A repository is open (tours walk through one). */
  canStart: boolean;
  onStart: (id: TourId) => void;
  onClose: () => void;
}

/** Help → Tours: every guided tour, to take (again) any time, and whether they're offered. */
export function ToursDialog({ done, offered, setOffered, canStart, onStart, onClose }: Props) {
  const { lanes } = useThemeColors();
  return (
    <Dialog
      title={t("toursDialog.tours")}
      wide
      className="tours-dialog"
      onCancel={onClose}
      buttons={
        <>
          <label className="checkbox tours-offered">
            <input type="checkbox" checked={offered} onChange={(event) => setOffered(event.target.checked)} />
            {t("toursDialog.offerATourWhenICome")}
          </label>
          <span className="spacer" />
          <Button kind="secondary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <p className="dialog-note-line">
        {canStart ? t("toursDialog.shortWalksThroughForgeGitThatPoint") : t("toursDialog.openARepositoryFirstTheTours")}
      </p>
      <ul className="tours-list">
        {TOURS.map((tour) => {
          const color = lanes[TOUR_LOOKS[tour.id].lane % lanes.length];
          return (
            <li key={tour.id} style={{ "--tour-color": color, "--tour-soft": withAlpha(color, 0.16) } as CSSProperties}>
              <span className="tour-offer-tile">{TOUR_LOOKS[tour.id].icon(16)}</span>
              <span className="tours-text">
                <strong>{tour.title}</strong>
                <span>
                  {t("toursDialog.summaryStopcountStops", { summary: tour.summary, stopCount: tour.stops.length })}
                </span>
              </span>
              {done.includes(tour.id) && (
                <span className="tours-done" title={t("toursDialog.taken")}>
                  <CheckIcon size={13} />
                </span>
              )}
              <Button kind="outline" disabled={!canStart} onClick={() => onStart(tour.id)}>
                <span className="button-label">{done.includes(tour.id) ? t("toursDialog.again") : t("toursDialog.start")}</span>
              </Button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
