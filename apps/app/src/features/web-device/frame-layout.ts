// How the key page's frame is laid out, as plain data, so a test can hold it to what makes the key page's own visibility check pass (DESIGN-3 section
// 4.1, item 2): the frame is one element for the app's life, shown by changing `display` on the container around it and nothing else, and while it is
// shown neither it nor anything above it carries a transform, an opacity under 1, a filter, a blend, a mask, a clip or an animation.

export const PANEL = { width: 360, height: 300 } as const;

/** The scrim and its centered column: a fixed container, `display: none` while no join or unlock is pending, above the settings overlay (z-index 9999). The scrim is a background colour alone. */
export function containerStyle(shown: boolean): Record<string, string | number> {
  return {
    display: shown ? "flex" : "none",
    position: "fixed",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 100_000,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
  };
}

/** The panel around the frame: its size, the surface behind it and rounded corners that clip nothing of the frame. */
export function panelStyle(surface: string, corner: number): Record<string, string | number> {
  return { width: PANEL.width, height: PANEL.height, maxWidth: "calc(100vw - 32px)", overflow: "hidden", borderRadius: corner, backgroundColor: surface };
}

/** The iframe's attributes: a function of the key page's origin alone, so no state change can alter it. There is no `key`: the element is never re-made. */
export function frameAttributes(origin: string, title: string): Record<string, string | Record<string, string | number>> {
  return {
    title,
    src: origin,
    // the ceremonies the key page runs are its own; the app's Permissions-Policy delegates these two to its origin alone
    allow: `publickey-credentials-get ${origin}; publickey-credentials-create ${origin}`,
    referrerPolicy: "no-referrer",
    style: { border: 0, width: "100%", height: "100%", display: "block" },
  };
}
