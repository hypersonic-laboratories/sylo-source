// What a pair of answers' measurements are keyed by (parts.tsx: usePairHeight, Pair), apart from the components so it is tested without the app.

/**
 * What a pair's measurements are keyed by: the window's width and the text size, then what the pair says. Each reading a pair keeps (a face's height, a
 * label's hugged width) is for this key and no other, so a width or text-size change drops it and the pair is measured again, whole: it never holds a size
 * from a window it is no longer in (the Fold unfolded, a rotate, a split screen).
 */
export function pairId(fontScale: number, windowW: number, key = ""): string {
  return `${fontScale}|${Math.round(windowW)}|${key}`;
}
