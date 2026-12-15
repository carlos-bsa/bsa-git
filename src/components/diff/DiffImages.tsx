import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { FileDiff, Media } from "../../api";
import { svgSize, svgText } from "../../lib/embeddedPictures";
import { missingSide } from "../../lib/media";
import { comparePixels, describePixelChanges, type PixelChanges } from "../../lib/pixels";
import { useStoredState } from "../../lib/settings";
import { t } from "../../i18n";
import { tx } from "../../i18n/rich";

type Mode = "side" | "swipe" | "onion" | "pixels";
type Side = "before" | "after";
interface Size {
  width: number;
  height: number;
}

const MODES: { mode: Mode; label: string; title: string }[] = [
  { mode: "side", label: t("diffImages.sideBySide"), title: t("diffImages.beforeAndAfterNextToEach") },
  { mode: "swipe", label: t("diffImages.swipe"), title: t("diffImages.oneOverTheOtherDragAcross") },
  { mode: "onion", label: t("diffImages.onionSkin"), title: t("diffImages.afterLaidOverBeforeSeeThrough") },
  { mode: "pixels", label: t("diffImages.changedPixels"), title: t("diffImages.thePixelsThatChangedHighlightedOver") },
];

/** Changed pixels are painted in this (a vivid pink that stands out on grey). */
const HIGHLIGHT: [number, number, number] = [255, 43, 140];

/** Drawings (SVGs) are shown at least this wide, and compared pixel by pixel at least this big. */
const VECTOR_WIDTH = 256;
const VECTOR_PIXELS = 512;

/** Small pictures (icons) are shown bigger, in whole steps, pixel by pixel, to about this size. */
const SMALL_PICTURE = 128;
const ENLARGED = 256;

/** How many times bigger to show a picture of `size` (1 for one that isn't small). */
function enlargement(size: Size | undefined): number {
  const longest = size ? Math.max(size.width, size.height) : 0;
  return longest > 0 && longest < SMALL_PICTURE ? Math.min(8, Math.floor(ENLARGED / longest)) : 1;
}

/** How big an SVG says it is (browsers say 300 × 150 for one that doesn't give a size). */
function vectorSize(url: string | null): Size | null {
  const text = url ? svgText(url) : null;
  const size = text ? svgSize(text) : null;
  return size ? { width: size[0], height: size[1] } : null;
}

/**
 * A picture before and after: side by side, one wiping over the other, faded over each
 * other (onion skin), or with the pixels that changed highlighted.
 */
export function DiffImages({ diff, media }: { diff: Pick<FileDiff, "path" | "sizeBefore" | "sizeAfter">; media: Media }) {
  const [stored, setMode] = useStoredState<Mode>("diff.imageMode", "side");
  const both = Boolean(media.before && media.after);
  const mode = both ? stored : "side";
  // A drawing has the size it says, and is drawn sharp at any size.
  const vector = media.format === "svg";
  const drawn = useMemo(() => (vector ? { before: vectorSize(media.before), after: vectorSize(media.after) } : null), [vector, media.before, media.after]);
  // How big the pictures shown are (previews of textures can be smaller than the files),
  // kept with the pictures they're of: a small one can load before an effect would run.
  const [sizes, setSizes] = useState<{ before: string | null; after: string | null; of: Partial<Record<Side, Size>> }>({ before: null, after: null, of: {} });
  const shown = sizes.before === media.before && sizes.after === media.after ? sizes.of : {};
  const loaded = (side: Side) => (event: { currentTarget: HTMLImageElement }) => {
    const { naturalWidth, naturalHeight } = event.currentTarget;
    const { width, height } = drawn?.[side] ?? { width: naturalWidth, height: naturalHeight };
    setSizes((current) => {
      const of = current.before === media.before && current.after === media.after ? current.of : {};
      if (of[side]?.width === width && of[side]?.height === height) return current;
      return { before: media.before, after: media.after, of: { ...of, [side]: { width, height } } };
    });
  };

  /** "2048 × 2048", and whether it's shown smaller. */
  const facts = (side: Side): string | null => {
    const file = side === "before" ? media.beforeDimensions : media.afterDimensions;
    const picture = shown[side];
    const [width, height] = file ?? (picture ? [picture.width, picture.height] : []);
    if (!width || !height) return null;
    const times = vector ? 1 : enlargement(picture);
    const shownAs = file && picture && picture.width < file[0] ? t("diffImages.shownSmaller") : times > 1 ? t("diffImages.shownTimesBigger", { times }) : "";
    return `${Math.round(width)} × ${Math.round(height)}${shownAs}`;
  };
  const missing = (side: Side) => (side === "before" ? media.beforeNote : media.afterNote) ?? missingSide(diff, side);

  return (
    <div className="diff-images-frame">
      {both && (
        <div className="diff-switch diff-image-modes" role="group" aria-label={t("diffImages.compareThePictures")}>
          {MODES.map(({ mode: each, label, title }) => (
            <button key={each} className={mode === each ? "selected" : undefined} aria-pressed={mode === each} onClick={() => setMode(each)} title={title}>
              <span className="button-label">{label}</span>
            </button>
          ))}
        </div>
      )}
      {mode === "side" ? (
        <div className="diff-media diff-images">
          {(["before", "after"] as const).map((side) => (
            <figure key={side} className="diff-media-side diff-image">
              <figcaption>
                {side === "before" ? t("common.before") : t("common.after")}
                {facts(side) && <span className="diff-media-facts">{facts(side)}</span>}
              </figcaption>
              <div className="diff-image-frame">
                {media[side] ? (
                  <img
                    src={media[side]!}
                    alt={`${diff.path}, ${side}`}
                    onLoad={loaded(side)}
                    // A small drawing (an icon) is shown bigger: it stays sharp. A small picture
                    // is too, in whole steps, its pixels kept square.
                    className={!vector && enlargement(shown[side]) > 1 ? "enlarged" : undefined}
                    style={
                      vector
                        ? { width: Math.max(shown[side]?.width ?? 0, VECTOR_WIDTH) }
                        : enlargement(shown[side]) > 1
                          ? { width: shown[side]!.width * enlargement(shown[side]) }
                          : undefined
                    }
                  />
                ) : (
                  <span className="diff-image-missing">{missing(side)}</span>
                )}
              </div>
            </figure>
          ))}
        </div>
      ) : (
        <>
          <div className="diff-image-sizes">
            <span>{tx("diffImages.beforeValue", { value: facts("before") && <span className="diff-media-facts">{facts("before")}</span> })}</span>
            <span>{tx("diffImages.afterValue", { value: facts("after") && <span className="diff-media-facts">{facts("after")}</span> })}</span>
          </div>
          {mode === "pixels" ? (
            <ChangedPixels before={media.before!} after={media.after!} path={diff.path} size={drawn ? atLeast(drawn.after ?? drawn.before, VECTOR_PIXELS) : undefined} />
          ) : (
            <Overlay
              mode={mode}
              before={media.before!}
              after={media.after!}
              path={diff.path}
              onLoad={loaded}
              size={shown.after ?? shown.before}
              pixelated={!vector && enlargement(shown.after ?? shown.before) > 1}
            />
          )}
        </>
      )}
    </div>
  );
}

/** After over before: wiped across with a handle (swipe) or faded (onion skin). */
function Overlay({
  mode,
  before,
  after,
  path,
  onLoad,
  size,
  pixelated,
}: {
  mode: "swipe" | "onion";
  before: string;
  after: string;
  path: string;
  onLoad: (side: Side) => (event: { currentTarget: HTMLImageElement }) => void;
  size: Size | undefined;
  /** A small picture, made bigger: its pixels kept square. */
  pixelated: boolean;
}) {
  const [swipe, setSwipe] = useState(50);
  const [fade, setFade] = useState(50);
  const stage = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const follow = (event: ReactPointerEvent) => {
    const box = stage.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    setSwipe(Math.min(100, Math.max(0, ((event.clientX - box.left) / box.width) * 100)));
  };
  const ratio = size ? size.width / size.height : 1;
  return (
    <div className="diff-overlay">
      <div className="diff-image-frame diff-overlay-frame">
        <div
          ref={stage}
          className={`diff-overlay-stage ${mode}${pixelated ? " pixelated" : ""}`}
          style={{ aspectRatio: size ? `${size.width} / ${size.height}` : undefined, width: `min(100%, calc(60vh * ${ratio}))` }}
          onPointerDown={(event) => {
            if (mode !== "swipe") return;
            dragging.current = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            follow(event);
          }}
          onPointerMove={(event) => dragging.current && follow(event)}
          onPointerUp={() => (dragging.current = false)}
          onPointerCancel={() => (dragging.current = false)}
        >
          <img src={before} alt={t("diffImages.pathBefore", { path })} onLoad={onLoad("before")} draggable={false} />
          <img
            src={after}
            alt={t("diffImages.pathAfter", { path })}
            onLoad={onLoad("after")}
            draggable={false}
            style={mode === "swipe" ? { clipPath: `inset(0 0 0 ${swipe}%)` } : { opacity: fade / 100 }}
          />
          {mode === "swipe" && (
            <div className="diff-swipe-handle" style={{ left: `${swipe}%` }} aria-hidden>
              <span />
            </div>
          )}
        </div>
      </div>
      <label className="diff-overlay-slider">
        <span>{t("common.before")}</span>
        <input
          type="range"
          min={0}
          max={100}
          value={mode === "swipe" ? 100 - swipe : fade}
          onChange={(event) => (mode === "swipe" ? setSwipe(100 - Number(event.target.value)) : setFade(Number(event.target.value)))}
          aria-label={mode === "swipe" ? t("diffImages.howMuchOfTheAfterPicture") : t("diffImages.howStronglyTheAfterPictureShows")}
        />
        <span>{t("common.after")}</span>
      </label>
    </div>
  );
}

/** `size` made bigger, keeping its shape, until its longer side is `pixels` (a drawing with no size: square). */
function atLeast(size: Size | null, pixels: number): Size {
  const { width, height } = size ?? { width: pixels, height: pixels };
  const scale = Math.max(1, pixels / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/** Loads a picture from a data: URL. */
function loadPicture(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const picture = new Image();
    picture.onload = () => resolve(picture);
    picture.onerror = () => reject(new Error(t("diffImages.couldntLoadThePicture")));
    picture.src = url;
  });
}

/** The after picture greyed out, with the pixels that changed since before highlighted. */
function ChangedPixels({ before, after, path, size }: { before: string; after: string; path: string; size?: Size }) {
  const [wantedWidth, wantedHeight] = [size?.width, size?.height];
  const canvas = useRef<HTMLCanvasElement>(null);
  const [result, setResult] = useState<{ changes: PixelChanges; size: Size; scaled: boolean } | { error: string } | null>(null);
  useEffect(() => {
    let current = true;
    setResult(null);
    Promise.all([loadPicture(before), loadPicture(after)])
      .then(([first, second]) => {
        const target = canvas.current;
        if (!current || !target) return;
        // Pictures of different sizes are compared at the after picture's size (drawings at `size`).
        const width = wantedWidth ?? second.naturalWidth;
        const height = wantedHeight ?? second.naturalHeight;
        const differentSize = wantedWidth === undefined && (first.naturalWidth !== width || first.naturalHeight !== height);
        const read = (picture: HTMLImageElement) => {
          const scratch = document.createElement("canvas");
          scratch.width = width;
          scratch.height = height;
          const context = scratch.getContext("2d", { willReadFrequently: true });
          if (!context) throw new Error(t("diffImages.couldntCompareThePictures"));
          context.drawImage(picture, 0, 0, width, height);
          return context.getImageData(0, 0, width, height).data;
        };
        target.width = width;
        target.height = height;
        const context = target.getContext("2d");
        if (!context) throw new Error(t("diffImages.couldntCompareThePictures"));
        const out = context.createImageData(width, height);
        const changes = comparePixels(read(first), read(second), width, height, out.data, HIGHLIGHT);
        context.putImageData(out, 0, 0);
        setResult({ changes, size: { width, height }, scaled: differentSize });
      })
      .catch((error: unknown) => current && setResult({ error: error instanceof Error ? error.message : String(error) }));
    return () => {
      current = false;
    };
  }, [before, after, wantedWidth, wantedHeight]);
  return (
    <div className="diff-overlay">
      <div className="diff-image-frame diff-overlay-frame">
        <canvas
          ref={canvas}
          className="diff-pixels"
          // As big as the other views: small textures are scaled up, pixel by pixel.
          style={result && "size" in result ? { width: `min(100%, calc(60vh * ${result.size.width / result.size.height}))` } : undefined}
          aria-label={t("diffImages.pathThePixelsThatChanged", { path })}
        />
      </div>
      <p className="diff-pixels-summary">
        {!result
          ? t("common.comparing")
          : "error" in result
            ? result.error
            : `${describePixelChanges(result.changes)}${result.scaled ? t("diffImages.theSizesDifferComparedAtWidth", { width: result.size.width, height: result.size.height }) : ""}`}
      </p>
    </div>
  );
}
