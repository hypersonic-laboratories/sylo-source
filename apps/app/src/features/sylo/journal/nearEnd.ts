/**
 * "The end of the page is within a screen": Your Sylo's scroll handler reports how far the end is, the Journal listens and asks for the
 * next seven days. A plain subscription (the scroll handler runs on the UI thread and only crosses over when the end is near).
 */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Called when the end of the page comes within a screen of the viewport. Returns what stops listening. */
export function onNearEnd(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportNearEnd() {
  for (const l of [...listeners]) l();
}

/** True when the end of the content is within `screens` viewports of the bottom edge. */
export function isNearEnd(offsetY: number, viewportHeight: number, contentHeight: number, screens = 1): boolean {
  "worklet";
  if (viewportHeight <= 0) return false;
  return contentHeight - (offsetY + viewportHeight) <= viewportHeight * screens;
}
