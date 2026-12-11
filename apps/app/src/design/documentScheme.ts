/**
 * The web page's own chrome in the app's Light/Dark choice, as Appearance.setColorScheme sets native chrome: scrollbars, form controls
 * and autofill (color-scheme), the canvas behind overscroll and resizing, and the browser's toolbar tint (theme-color).
 * public/index.html paints the device's scheme until this first runs.
 */
import type { Scheme } from "./tokens";

/** The parts of the document it paints. */
export type PageDocument = Pick<Document, "documentElement" | "body" | "querySelectorAll">;

export function paintDocument(page: PageDocument, scheme: Scheme, canvas: string): void {
  const root = page.documentElement;
  root.style.colorScheme = scheme;
  // the shell stylesheet gives body its own `light dark` (public/index.html), which would otherwise win over the root for everything inside it, scrollbar thumbs included
  page.body.style.colorScheme = scheme;
  root.style.backgroundColor = canvas;
  page.body.style.backgroundColor = canvas;
  page.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute("content", canvas));
}
