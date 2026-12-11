/** Web twins: inject a stylesheet once (keyframes, masks) — keeps `.web.tsx` files self-contained. */
const injected = new Set<string>();

export function injectCSS(id: string, css: string) {
  if (typeof document === "undefined" || injected.has(id)) return;
  injected.add(id);
  const el = document.createElement("style");
  el.id = `sylo-${id}`;
  el.textContent = css;
  document.head.appendChild(el);
}
