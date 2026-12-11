/**
 * The paint slot: the one sealed-cache slot (./sealed-cache.ts) that holds what the web chat last showed, as a plain node tree, so the next visit draws it
 * from the first few kilobytes of script before the app has loaded (src/boot/paint). The app writes it (src/boot/paint/keeper.ts) and only a web login
 * (core/companion) does; the paint stage reads it and never writes. It lives in the companion's shelf, so it is encrypted at rest under the login's own key and
 * goes with every wipe of the cache (sign-out, a login's end, another account) with no code of its own.
 *
 * Zod-free and import-free: the paint stage must not load anything big, and this is read on its path.
 */
/** The slot's name in the cache. */
export const PAINT_SLOT = "paint";

/** The IndexedDB database of the web cache's shelf (core/cache/cache.ts `CACHE_ID`): what the paint stage opens read-only. A test holds the two together. */
export const PAINT_SHELF = "sylo-cache";

/** The most JSON a slot may hold: a larger snapshot is not kept. */
export const PAINT_MAX_BYTES = 600 * 1024;

/** How wide the window was: the app's compact/wide split (a phone, a window with the sidebar beside the page, a wide window; nav/frame-geometry.ts). */
export type WidthClass = "compact" | "medium" | "wide";

export type PaintScheme = "light" | "dark";

/** One element of the snapshot: its tag, the attributes the whitelist kept (./whitelist.ts) and its children. */
export interface PaintElement {
  readonly t: string;
  readonly a?: Readonly<Record<string, string>>;
  readonly c?: readonly PaintNode[];
}

/** A node of the snapshot: text, or an element. */
export type PaintNode = string | PaintElement;

/** What the slot keeps. */
export interface PaintSlot {
  /** The shape's version: a slot of another shape is no slot. */
  readonly v: 1;
  /** When it was taken (ms). */
  readonly at: number;
  /** The protocol minor of the build that took it (informational). */
  readonly minor: number;
  readonly width: WidthClass;
  readonly scheme: PaintScheme;
  /** The text of the page's runtime style sheets, and the faces' `@font-face`; cleaned again when drawn (./whitelist.ts `cleanSheet`). */
  readonly style: string;
  /** What `#root` held, as the whitelist took it. */
  readonly tree: readonly PaintNode[];
}

/** The window's width class: under 600 pt a phone's layout, 600 up the sidebar beside the page, 1024 up the wide page column (design/tokens.ts breakpoints.medium, nav/frame-geometry.ts wideAt). */
export function widthClassOf(width: number): WidthClass {
  if (width < 600) {
    return "compact";
  }
  return width < 1024 ? "medium" : "wide";
}

export function isPaintSlot(value: unknown): value is PaintSlot {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { v, at, minor, width, scheme, style, tree } = value as Record<string, unknown>;
  return (
    v === 1 &&
    typeof at === "number" &&
    Number.isFinite(at) &&
    typeof minor === "number" &&
    (width === "compact" || width === "medium" || width === "wide") &&
    (scheme === "light" || scheme === "dark") &&
    typeof style === "string" &&
    Array.isArray(tree)
  );
}
