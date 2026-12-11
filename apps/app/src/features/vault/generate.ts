// A strong password for a new login, in the shape iCloud Keychain suggests (three groups of six, `xxxxxx-xxxxxx-xxxxxx`): easy to read out or
// type on another device, about 90 bits (25 letters in 16 places, one capital of 24 and one digit of 8 at 2 of the 18 places), with a capital
// and a digit so the sites that insist on them accept it. It is a suggestion only: the person sees it in the field and can change it, and it
// goes nowhere but the Vault.
import { randomBytes } from "../../core/platform/random.ts";

const LOWER = "abcdefghijkmnopqrstuvwxyz";
const UPPER = "ABCDEFGHJKLMNPQRSTUVWXYZ";
const DIGITS = "23456789";
const GROUPS = 3;
const GROUP = 6;

/** A random index below `limit` (at most 256) with no modulo bias: bytes at or above the largest multiple of `limit` are drawn again. */
function below(limit: number): number {
  const top = 256 - (256 % limit);
  for (;;) {
    for (const byte of randomBytes(16)) {
      if (byte < top) return byte % limit;
    }
  }
}

function pick(from: string): string {
  return from[below(from.length)] ?? "";
}

/** One suggestion: lower-case letters, one capital and one digit at random places, in groups joined by dashes. */
export function suggestPassword(): string {
  const letters = Array.from({ length: GROUPS * GROUP }, () => pick(LOWER));
  const places = new Set<number>();
  while (places.size < 2) places.add(below(letters.length));
  const [capital, digit] = [...places];
  if (capital !== undefined) letters[capital] = pick(UPPER);
  if (digit !== undefined) letters[digit] = pick(DIGITS);
  const groups: string[] = [];
  for (let at = 0; at < letters.length; at += GROUP) groups.push(letters.slice(at, at + GROUP).join(""));
  return groups.join("-");
}
