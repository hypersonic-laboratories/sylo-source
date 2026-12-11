/**
 * Where a streaming block's words end (StreamingText's veils start there), measured in the commit
 * itself, so the geometry always describes exactly the words on screen.
 *
 * Native: a zero-size marker View sits at the end of the block's Text and is measured synchronously
 * (layout is synchronous on the New Architecture). Native can't measure inside a text, so
 * `textEndAt` returns null and the block uses the end it measured at its previous commit.
 * Web: textEnd.web.ts reads the DOM.
 */
export type TextEnd = { x: number; y: number; height: number };
/** The block's frame (`box`), the row holding its Text (`row`), the end marker (`mark`, native only). */
export type TextRefs = { box: unknown; row: unknown; mark: unknown; lineHeight: number };

type Box = { x: number; y: number };
function rectOf(node: unknown): Box | null {
  const el = node as { getBoundingClientRect?: () => Box } | null;
  return el?.getBoundingClientRect ? el.getBoundingClientRect() : null;
}

/** Where all of the block's text ends now, relative to `box`. */
export function textEndNow({ box, row, mark, lineHeight }: TextRefs): TextEnd | null {
  const b = rectOf(box);
  const r = rectOf(row);
  const m = rectOf(mark);
  if (!b || !r || !m || !(lineHeight > 0)) return null;
  // the marker sits on its line's baseline; every line is lineHeight tall (RN sets it on each)
  const line = Math.max(0, Math.floor((m.y - r.y) / lineHeight));
  return { x: m.x - b.x, y: r.y - b.y + line * lineHeight, height: lineHeight };
}

/** Where its first `len` characters end now: not measurable inside a native text. */
export function textEndAt(refs: TextRefs, len: number): TextEnd | null {
  void refs;
  void len;
  return null;
}
