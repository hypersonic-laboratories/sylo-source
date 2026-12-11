/**
 * The glyph of a pod app in the tab bar and the sidebar: always one of the pack (packages/bundle/src/glyph-pack.ts; the bundle standard, rule 47), never a drawing
 * a bundle carries. `currentColor` is the one ink, the 24 box is exact (pod-pack.ts crops each drawing so its optical size matches the tab glyphs), the outline form
 * has the house weight and the solid form is the selected one. An id the pack does not hold, or none, draws the plain default.
 *
 * The pack is brought in by `loadPodPack` (the web fetches it as a chunk of its own: ./pod-pack-load.web.ts), first asked for when a glyph beyond the default
 * and Music's note is drawn. Until it is in, those two draw from ./pod-pack-first.ts and any other glyph of the pack draws nothing (never another app's or
 * the default), uncached, so it draws right once the pack is in. Which glyph an id names is decided from the pack's ids, never from whether its drawings are in.
 */
import { DEFAULT_GLYPH_ID, isGlyphId } from "@sylo/bundle/glyph-pack";

import type { PodGlyphs } from "@/apps/registry";
import { POD_FIRST } from "./pod-pack-first";
import { loadPack } from "./pod-pack-load";
import { syloNavGlyphs } from "./sylo-nav";

const XMLNS = "http://www.w3.org/2000/svg";
const cache = new Map<string, PodGlyphs>();

let pack: typeof POD_FIRST | undefined;
let arriving: Promise<void> | undefined;
/** Whoever waits for the pack: `onPodPack` listeners (a screen that redraws on it) and `whenPodPack` runs. While any waits, a failed download is tried again. */
const waiting = new Set<() => void>();

/** Whether the pack's drawings are in (a screen that keeps glyphs it made reads this, and `onPodPack`, to make them again). */
export const podPackReady = (): boolean => pack !== undefined;

/** The waits before the pack is asked for again after a failed download, while someone waits for it (and whenever the page comes back online). */
const PACK_RETRY_MS = [2_000, 8_000, 30_000, 120_000];
let tries = 0;
/** The one retry timer: never two, cleared when nobody waits any more. */
let retry: ReturnType<typeof setTimeout> | undefined;
let drawnAsked = false;
const page = (): Window | undefined => (typeof window === "undefined" ? undefined : window);

function clearRetry(): void {
  if (retry !== undefined) clearTimeout(retry);
  retry = undefined;
}

/** Asks for the pack unless it is in or a retry is already set; a failure sets the next retry while anyone waits. */
function ask(): void {
  if (pack !== undefined || retry !== undefined) return;
  // a download already on its way (anyone's) is followed, not asked for twice
  (arriving ?? loadPodPack()).catch(later);
}

/** After a failed download: the next retry, one timer at a time, while anyone waits and retries are left. */
function later(): void {
  const wait = PACK_RETRY_MS[tries];
  if (waiting.size === 0 || wait === undefined || retry !== undefined || pack !== undefined) return;
  tries += 1;
  retry = setTimeout(() => {
    retry = undefined;
    ask();
  }, wait);
}

/** Back online: the waiting retry, if any, is asked now. */
function online(): void {
  clearRetry();
  ask();
}

/** Calls `listener` whenever the pack comes in (by any caller's download), and keeps asking for it while listened to; returns how to stop. */
export function onPodPack(listener: () => void): () => void {
  if (waiting.size === 0) page()?.addEventListener?.("online", online);
  waiting.add(listener);
  ask();
  return () => {
    waiting.delete(listener);
    if (waiting.size === 0) {
      clearRetry();
      page()?.removeEventListener?.("online", online);
    }
  };
}

/** Runs `run` once the pack is in (at once when it is), asking for it as `onPodPack` does; returns how to cancel. */
export function whenPodPack(run: () => void): () => void {
  if (pack !== undefined) {
    run();
    return () => undefined;
  }
  let done = false;
  let stop: () => void = () => undefined;
  stop = onPodPack(() => {
    if (done) return;
    done = true;
    stop();
    run();
  });
  // the phones' pack comes at once, inside onPodPack: the listener ran before `stop` was set, so it is stopped here
  if (done) stop();
  return () => {
    done = true;
    stop();
  };
}

function arrived(drawings: typeof POD_FIRST): void {
  pack = drawings;
  tries = 0;
  clearRetry();
  for (const listener of [...waiting]) listener();
}

/** Brings the pack in (at once on the phones, the web's download of it); resolves when it is in. A download that fails is tried again by the next call. */
export function loadPodPack(): Promise<void> {
  if (pack !== undefined) return Promise.resolve();
  if (arriving !== undefined) return arriving;
  const loaded = loadPack();
  if (!(loaded instanceof Promise)) {
    arrived(loaded);
    return Promise.resolve();
  }
  arriving = loaded
    .then((drawings) => {
      arrived(drawings);
    })
    .finally(() => {
      arriving = undefined;
    });
  return arriving;
}

/** A glyph not drawn yet: an empty box of the glyph's size. */
const WAITING: PodGlyphs = { idle: `<svg xmlns="${XMLNS}" viewBox="0 0 24 24"/>`, selected: `<svg xmlns="${XMLNS}" viewBox="0 0 24 24"/>` };

/** The drawing of a pack id: from the first ones for the default and Music's note; any other asks for the pack (the phones' comes at once), and is undefined until it is in. */
function drawingOf(id: string): (typeof POD_FIRST)[string] | undefined {
  if (Object.hasOwn(POD_FIRST, id)) return (pack ?? POD_FIRST)[id];
  if (pack === undefined && !drawnAsked) {
    // asked once by drawing (the phones' comes at once); a screen that waits for it (onPodPack) keeps asking after a failure, not each draw
    drawnAsked = true;
    ask();
  }
  return pack !== undefined && Object.hasOwn(pack, id) ? pack[id] : undefined;
}

function navId(id: string): keyof typeof syloNavGlyphs | undefined {
  const own = id.startsWith("sylo-") ? id.slice("sylo-".length) : undefined;
  // an own property only: an id like `constructor` or `sylo-toString` must not reach the object's inherited members
  return own !== undefined && Object.hasOwn(syloNavGlyphs, own) ? (own as keyof typeof syloNavGlyphs) : undefined;
}

function build(id: string): PodGlyphs | undefined {
  const house = navId(id);
  if (house !== undefined) {
    const paths = syloNavGlyphs[house];
    const svg = (d: string) => `<svg xmlns="${XMLNS}" viewBox="0 0 24 24"><path d="${d}" fill="currentColor"/></svg>`;
    return { idle: svg(paths.idle), selected: svg(paths.selected) };
  }
  if (!isGlyphId(id)) return undefined;
  const drawn = drawingOf(id);
  // nothing yet while the pack is not in; once it is, an id it lacks draws the default
  if (drawn === undefined) return pack === undefined ? WAITING : undefined;
  const [box, idle, solid, thicken] = drawn;
  const head = `<svg xmlns="${XMLNS}" viewBox="${box}">`;
  return {
    idle: `${head}<path d="${idle}" fill="currentColor" stroke="currentColor" stroke-width="${thicken}" stroke-linejoin="round"/></svg>`,
    selected: `${head}<path d="${solid}" fill="currentColor"/></svg>`,
  };
}

/** The pack's glyph for `id`; the default's when `id` is absent or not in the pack. */
export function podPackGlyphs(id: string | undefined): PodGlyphs {
  const key = id ?? DEFAULT_GLYPH_ID;
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const own = build(key);
  // the pack is not in yet and this glyph is not one of the first: nothing now, and not kept, so the next draw after the pack has come is right
  if (own === WAITING) return WAITING;
  const made = own ?? (build(DEFAULT_GLYPH_ID) as PodGlyphs);
  cache.set(key, made);
  return made;
}

/** Whether the app has this glyph: one of Sylo's own or an id of the pack (pod-glyph.test.ts holds every id to a drawing), whether or not the drawings are in. */
export const hasPodGlyph = (id: string): boolean => navId(id) !== undefined || isGlyphId(id);
