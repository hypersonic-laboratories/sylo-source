// The web: a layer over the page (the chats panel, Your Sylo's panel over a narrow window) holds the page's <main> inert while it's up.
// Holds are counted, so the page comes back only when the last layer over it lets go, never under another that's still open.

type Inertable = { setAttribute(name: string, value: string): void; removeAttribute(name: string): void };

const holds = new WeakMap<Inertable, number>();

/** Make `el` inert until the returned release is called (once; calling it again does nothing). */
export function holdInert(el: Inertable): () => void {
  holds.set(el, (holds.get(el) ?? 0) + 1);
  el.setAttribute("inert", "");
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    const left = (holds.get(el) ?? 1) - 1;
    if (left > 0) {
      holds.set(el, left);
      return;
    }
    holds.delete(el);
    el.removeAttribute("inert");
  };
}
