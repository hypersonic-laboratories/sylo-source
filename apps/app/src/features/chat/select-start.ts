// Where Select starts, as Android's own long press does: on the word under your finger, an address or a link taken whole.
// Apart from the bubble so the arithmetic is tested without a screen.

export type TextRange = { start: number; end: number };
/** One line of laid-out text, as a Text's onTextLayout reports it (the bubble's own coordinates). */
export type LaidLine = { text: string; x: number; y: number; width: number; height: number };

// a run of letters and digits, kept whole across ' ’ @ . _ : / + - when another letter or digit follows ("it’s", "maker@example.com", "10:30")
const WORD = /[\p{L}\p{N}\p{M}]+(?:['’@._:/+-][\p{L}\p{N}\p{M}]+)*/gu;

/** The word around `index` (the one before it when it falls between words); everything when there is no word. */
export function wordRangeAt(text: string, index: number): TextRange {
  let before: TextRange | null = null;
  for (const m of text.matchAll(WORD)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (index >= start && index < end) return { start, end };
    if (end <= index) before = { start, end };
    else return before && index - before.end <= start - index ? before : { start, end };
  }
  return before ?? { start: 0, end: text.length };
}

/** The character index nearest a point in the bubble, from its laid-out lines: the line the point is in (the nearest, past either end), then how far along it. */
export function indexAtPoint(lines: readonly LaidLine[], x: number, y: number): number {
  if (lines.length === 0) return 0;
  let at = 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const off = y < line.y ? line.y - y : y > line.y + line.height ? y - (line.y + line.height) : 0;
    if (off < nearest) {
      nearest = off;
      at = i;
    }
  }
  let before = 0;
  for (let i = 0; i < at; i++) before += lines[i]?.text.length ?? 0;
  const line = lines[at];
  if (!line || line.width <= 0) return before;
  const along = Math.min(Math.max((x - line.x) / line.width, 0), 1);
  return before + Math.min(Math.round(along * line.text.length), Math.max(line.text.length - 1, 0));
}

/** Whether a message's menu offers Select: your Sylo's words always, yours when they have words (a picture or a voice message with none has nothing to select). */
export function offersSelect(who: "you" | "sylo", words: string): boolean {
  return who === "sylo" || words.trim() !== "";
}

/**
 * The chat's Select state for a message (or none): which message, where on the screen the hold was, and where the held bubble's top corner
 * was then (so the point can follow the bubble if the list moves it before the words are drawn). All dropped when Select ends.
 */
export function selectingState(
  id: string | null,
  at?: { x: number; y: number } | null,
  from?: { x: number; y: number } | null,
): { selecting: string | null; selectAt: { x: number; y: number } | null; selectFrom: { x: number; y: number } | null } {
  return { selecting: id, selectAt: id === null ? null : (at ?? null), selectFrom: id === null ? null : (from ?? null) };
}

/** Where the hold is now: the held bubble has moved from `from` to `now`, so the point moved with it (the point as it was without a `from`). */
export function pointNow(at: { x: number; y: number }, from: { x: number; y: number } | null, now: { x: number; y: number }): { x: number; y: number } {
  return from ? { x: now.x + (at.x - from.x), y: now.y + (at.y - from.y) } : at;
}

/** A colour as the native side takes it: an ARGB integer (a hex colour, opaque, or `rgba()` with its alpha). */
export function argbOf(colour: string): number {
  const rgba = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(colour.trim());
  const [r, g, b, a] = rgba
    ? [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), Math.round(Math.min(Math.max(rgba[4] === undefined ? 1 : Number(rgba[4]), 0), 1) * 255)]
    : [...hexParts(colour), 255];
  return (a << 24) | (r << 16) | (g << 8) | b | 0;
}

function hexParts(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6);
  const n = Number.parseInt(full, 16);
  return Number.isNaN(n) ? [0, 0, 0] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
