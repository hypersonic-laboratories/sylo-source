/**
 * EdgeBlur: the blur under an iPhone's header (./EdgeBlur.ios.tsx). Nothing anywhere else: Android has no cheap blur of what is behind a view, and the web
 * and the desktop apps keep the header's fade as it is (./EdgeFade.tsx).
 */
export function EdgeBlur(_: { height: number }) {
  return null;
}
