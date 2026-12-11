// The shapes the box's screen takes (the browser-box spec, rule 126). It is a desktop until a viewer holds control: then it tells its picture's
// shape, and the screen becomes the nearest of these modes, which apps/browser/image/xorg.conf lists, so the browser's window fills the picture and
// the person needs no zoom to read it. Chrome's scale is fixed at 1.5, so a phone's 768 pixels are 512 CSS pixels, near the narrowest window Chrome
// makes, and a desktop's 1920 are 1280.

export interface Screen {
  readonly width: number;
  readonly height: number;
}

/** The screen as the box starts, and as it comes back when control does: a desktop of 1280 by 800 CSS pixels (apps/browser/image/neko.yaml). */
export const DEFAULT_SCREEN: Screen = Object.freeze({ width: 1920, height: 1200 });
/** Chrome's scale in the box (`--force-device-scale-factor`, apps/browser/image/chrome-launch.sh): a mode's pixels divided by it are the CSS pixels a page sees. */
export const BOX_SCALE = 1.5;
/** neko's screen refresh, which every mode here is made for. */
export const SCREEN_RATE = 30;
/** The picture's sides, in points, a viewer may report: anything else is not a viewer's picture. */
export const MIN_SIDE = 100;
export const MAX_SIDE = 8192;

/** The modes of the box's xorg.conf, from the narrowest shape to the widest. */
export const SCREENS: readonly Screen[] = Object.freeze(
  [
    [768, 1664],
    [768, 1536],
    [768, 1408],
    [768, 1368],
    [768, 1216],
    [768, 1152],
    [768, 1024],
    [768, 960],
    [1024, 1024],
    [1280, 1024],
    [1152, 864],
    [1920, 1200],
    [1920, 1080],
    [1920, 960],
    [1536, 640],
  ].map(([width, height]) => Object.freeze({ width: width as number, height: height as number })),
);

/** The mode whose shape is nearest a picture of `width` by `height` points, by the ratio of its sides; undefined for a size no viewer has. */
export function screenFor(width: unknown, height: unknown): Screen | undefined {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < MIN_SIDE ||
    height < MIN_SIDE ||
    width > MAX_SIDE ||
    height > MAX_SIDE
  ) {
    return undefined;
  }
  const want = Math.log(width / height);
  let best = SCREENS[0] as Screen;
  let off = Number.POSITIVE_INFINITY;
  for (const mode of SCREENS) {
    const gap = Math.abs(Math.log(mode.width / mode.height) - want);
    if (gap < off) {
      best = mode;
      off = gap;
    }
  }
  return best;
}
