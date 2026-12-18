// Text from outside this repository (a pull request's names, addresses, subjects and paths): what of it can be printed or written as it is. Kept
// apart from the import, which reads the record of who agreed (agreement.ts), a record held to the same rule for an address.

// What ends a line, moves a terminal's cursor or reorders the text around it: C0 and C1 controls, DEL, the line and paragraph separators and
// the bidi marks and controls. Nothing from the remote holding one reaches a commit, and what is printed shows each as an escape.
const UNSAFE: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x061c, 0x061c],
  [0x200e, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
];

function unsafe(character: string): boolean {
  const point = character.codePointAt(0) ?? 0;
  return UNSAFE.some(([from, to]) => point >= from && point <= to);
}

export function holdsUnsafe(value: string): boolean {
  return [...value].some(unsafe);
}

/** The text with each character UNSAFE names written as its escape, so it prints on one line and as it is. */
export function escaped(value: string): string {
  return [...value].map((character) => (unsafe(character) ? `\\u${(character.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}` : character)).join("");
}

export const quoted = (value: string): string => escaped(JSON.stringify(value));

/** An address of one line shaped name@domain: nothing that would end the line it is written on or open another address. */
export function plainAddress(email: string): boolean {
  return !holdsUnsafe(email) && /^[^\s<>@]+@[^\s<>@]+$/u.test(email);
}
