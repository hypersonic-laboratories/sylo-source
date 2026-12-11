/** The `state` query of a `sylo://chat?state=...` deep link, or null. */
export function stateFromUrl(url: string): string | null {
  const m = /[?&]state=([^&#]+)/.exec(url);
  if (!m?.[1]) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

export type LinkState = { state: string | null; seq: number };

let link: LinkState = { state: null, seq: 0 };
const listeners = new Set<() => void>();

export function takeLinkUrl(url: string | null) {
  const state = url ? stateFromUrl(url) : null;
  if (!state) return;
  link = { state, seq: link.seq + 1 };
  for (const l of listeners) l();
}

export const subscribeLinkState = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export const getLinkState = (): LinkState => link;
