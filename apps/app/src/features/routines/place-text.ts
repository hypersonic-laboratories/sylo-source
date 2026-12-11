// The words of a place the person types (client protocol, rule 994), apart from the screen so they stand alone.

/** What a place the person typed is, once trimmed: nothing for an empty one (the network's guess again). */
export function typedPlace(text: string): string | undefined {
  const trimmed = text.normalize("NFC").trim().replace(/\s+/gu, " ");
  return trimmed === "" ? undefined : trimmed;
}

/** Whether `text` is a place the wire takes: as the edge's `cleanPlace` reads one. */
export function isPlaceText(text: string): boolean {
  return text.length <= 80 && /^[\p{L}\p{M}\p{N} .,'’()-]+$/u.test(text);
}
