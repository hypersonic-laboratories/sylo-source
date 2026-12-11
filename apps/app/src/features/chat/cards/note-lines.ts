/**
 * The sentences of a card's honest line, one per row when the line can't take one row ("You send it from Messages." / "Sylo can't send texts or see your
 * messages."). A sentence ends at a full stop, a question or an exclamation mark followed by a space, so a price ("$142.18") or a number never splits.
 */
export function noteSentences(text: string): string[] {
  return text
    .trim()
    .replace(/([.!?。！？])\s+/g, "$1\n")
    .split("\n")
    .filter((sentence) => sentence.length > 0);
}
