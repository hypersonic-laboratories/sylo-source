// The ids drawn for what the model names back in a command line (a routine's, a document's, a page's). The parser reads a word that starts
// with `--` as a flag, so no id drawn here starts with `-`; ids kept before this rule stay valid, as nothing refuses one.
import { encodeBase64url } from "./base64url.ts";

/** `length` secure random bytes, from the platform's source, which this module leaves to its caller. */
export type RandomBytes = (length: number) => Uint8Array;

/** A source that draws this many ids starting with `-` in a row is broken: one in 64 draws does, so real ones never come close. */
const MAX_DRAWS = 32;

/**
 * A new id: 22 characters of base64url from sixteen random bytes, drawn again while it starts with `-`. The redraw keeps every id that
 * doesn't start with it equally likely: 127.98 bits, log2(64 / 63) ≈ 0.023 fewer than sixteen bytes alone.
 */
export function drawId(random: RandomBytes): string {
  for (let draws = 0; draws < MAX_DRAWS; draws++) {
    const id = encodeBase64url(random(16));
    if (!id.startsWith("-")) {
      return id;
    }
  }
  throw new Error("the random source drew only ids that start with -");
}
