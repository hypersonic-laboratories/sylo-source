/**
 * The reference for the native text engines (Android `WordCut.kt` in React Native's TextLayoutManager, iOS `RCTTextLayoutManager`): what a text cut to `limit`
 * lines in a room `cols` columns wide comes out as when the engine cuts at a word inside layout. Pure, no React. `clamp-vectors.json` holds its outputs; the
 * native code is held to them (the dev vectors screen draws every vector and a rig reads the drawn text back).
 *
 * The room is counted in columns: one for a letter, two for a wide one (a CJK letter, an emoji). The platform's own clamp (`platformCut`) is what the engine
 * starts from: the first `limit` lines, the last one kept as far as a "…" and the letters before it fit, at a letter.
 */
import { clusters, cutIndices, endedAt, POOR, TIERS } from "./clamp.ts";

const WIDE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦\u{20000}-\u{3FFFD}]/u;

/** The columns a letter (a grapheme cluster) takes. */
export function columns(letter: string): number {
  return WIDE.test(letter) ? 2 : 1;
}

function width(text: string): number {
  return clusters(text).reduce((w, c) => w + columns(c), 0);
}

/** A text's lines in a room `cols` columns wide: words wrap greedily, a word longer than a line breaks at the line's end, a line break ends its line. Spaces hang at the end of a line. */
export function layText(text: string, cols: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const token of text.match(/\n|[^\S\n]+|\S+/gu) ?? []) {
    // a line break ends its line, however much room is left
    if (token === "\n") {
      lines.push(`${line}\n`);
      line = "";
      continue;
    }
    if (/^\s+$/u.test(token)) {
      line += token;
      continue;
    }
    if (width(line) + width(token) > cols && line.trim() !== "") {
      lines.push(line);
      line = "";
    }
    let rest = token;
    while (width(rest) > cols) {
      let head = "";
      let w = 0;
      for (const c of clusters(rest)) {
        if (w + columns(c) > cols && head !== "") break;
        head += c;
        w += columns(c);
      }
      lines.push(head);
      rest = rest.slice(head.length);
    }
    line += rest;
  }
  if (line !== "") lines.push(line);
  return lines;
}

/** The stock platform clamp: the first `limit` lines, the last one kept as far as the letters and a "…" fit, at a letter. */
export function platformCut(text: string, cols: number, limit: number): { shown: string; end: number } {
  const lines = layText(text, cols);
  if (lines.length <= limit) return { shown: text, end: text.length };
  const head = lines.slice(0, limit - 1).join("");
  let kept = "";
  let w = 0;
  for (const c of clusters(text.slice(head.length))) {
    // the platform ends the last line at its own break: the "…" takes the place of what follows
    if (c === "\n" || w + columns(c) > cols - 1) break;
    kept += c;
    w += columns(c);
  }
  return { shown: `${head}${kept}…`, end: head.length + kept.length };
}

/** The cuts to try for a platform cut at `end`: those at most `end` and the first one after it (the platform keeps room for a full "…", a word just past it may fit). */
function candidates(text: string, end: number, tier: number): number[] {
  const all = cutIndices(text, tier);
  const out = all.filter((i) => i <= end);
  const beyond = all.find((i) => i > end);
  if (beyond !== undefined) out.push(beyond);
  return out;
}

/** The most cuts laid out before the platform's own cut is kept. */
const MAX_TRIES = 8;

/**
 * What the engine draws: the whole text, or the text up to the last cut (`cutIndices`) at or before the platform's, or the first one after it where that fits, with a "…", stepping back while it overflows. A
 * one-line cut that keeps under half of its room (a short word before a long code) is made again with more places to cut (tiers 1 and 2), while there are longer ones.
 */
export function engineClamp(text: string, cols: number, limit: number): string {
  if (layText(text, cols).length <= limit) return text;
  const stock = platformCut(text, cols, limit);
  let best = stock.shown;
  for (let tier = 0; tier < TIERS; tier++) {
    const cuts = candidates(text, stock.end, tier);
    if (cuts.length === 0) {
      if (tier === 0) break;
      continue;
    }
    let found: string | undefined;
    let foundAt = 0;
    let tries = 0;
    for (let k = cuts.length - 1; k >= 0; k--) {
      const cut = endedAt(text, cuts[k] as number);
      if (layText(cut, cols).length <= limit) {
        found = cut;
        foundAt = cuts[k] as number;
        break;
      }
      tries += 1;
      if (tries >= MAX_TRIES) break;
    }
    if (found !== undefined) {
      best = found;
      const poor = limit === 1 && tier < TIERS - 1 && width(found) < POOR * cols;
      if (!poor || !candidates(text, stock.end, tier + 1).some((i) => i > foundAt)) return found;
    } else if (limit !== 1) break;
  }
  return best;
}
