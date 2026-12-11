// The desktop window's title bar takes the colour of the page's backdrop (macOS draws it in the window's own colour: apps/desktop's
// "Transparent" title bar), so a screen with a backdrop of its own, the egg's, has no darker strip above it. The app sets one colour for
// every screen (priority 0); a screen with its own backdrop sets it while it shows (priority 1), and the app's returns after it. Only a
// `#rrggbb` colour is ever sent. A phone or a browser tab has no window to colour: nothing is sent.
//
// The bar's title and buttons follow macOS's own light or dark, not the app's theme: a colour on the other side of that (a light page under
// a dark Mac) would leave white words on white, so then the window gets the system's own colour back (an empty string).
import { useEffect } from "react";

import { tintWindow } from "./app.ts";

type Entry = { readonly color: string; readonly priority: number };

const entries: Entry[] = [];
let sent: string | undefined;

/** Whether a `#rrggbb` is a light colour (its luminance past the middle). */
export function isLight(color: string): boolean {
  const channel = (at: number) => Number.parseInt(color.slice(at, at + 2), 16) / 255;
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5) > 0.5;
}

/** Whether macOS is in dark mode, as the page reads it (the window's own appearance); light where it can't tell. */
function systemDark(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
}

function apply(): void {
  let top: Entry | undefined;
  for (const entry of entries) {
    if (!top || entry.priority >= top.priority) {
      top = entry;
    }
  }
  if (!top) {
    return;
  }
  const next = isLight(top.color) === systemDark() ? "" : top.color;
  if (next === sent) {
    return;
  }
  sent = next;
  void tintWindow(next);
}

/** The window's bar takes `color` (a `#rrggbb`) while this is mounted and `active`, over any colour of a lower priority. */
export function useWindowTint(color: string, priority = 1, active = true): void {
  useEffect(() => {
    if (!active || !/^#[0-9a-fA-F]{6}$/.test(color)) {
      return;
    }
    const entry: Entry = { color, priority };
    entries.push(entry);
    apply();
    return () => {
      entries.splice(entries.indexOf(entry), 1);
      apply();
    };
  }, [color, priority, active]);
}

// the Mac's own light or dark changing under the app
if (typeof matchMedia === "function") {
  matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", apply);
}
