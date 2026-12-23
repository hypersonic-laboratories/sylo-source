/** Who a person's disc shows, apart from how it is drawn (PersonDisc.tsx): their initials, and the gradient that is always theirs. */

/** Pastel pairs, light to deep: ink reads at 4.5:1 or better on every one of them (person-disc.test.ts measures it). */
export const PERSON_FILLS = [
  ["#CBDFEE", "#93B7D6"],
  ["#F6DCD2", "#E3AF9F"],
  ["#E2CFE5", "#B995BF"],
  ["#CFE3D2", "#93BE9C"],
  ["#FAEBD0", "#E3C48F"],
  ["#C5CCEA", "#929DD0"],
  ["#F7CDBD", "#E89A80"],
  ["#C6E3E1", "#84BAB7"],
] as const satisfies readonly (readonly [string, string])[];
export const PERSON_INK = "#111217";

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** The gradient of a person, by their account: the same on every device and after a new name, and two people called Sam rarely share one. */
export function personFill(account: string): readonly [string, string] {
  return PERSON_FILLS[hash(account) % PERSON_FILLS.length] ?? PERSON_FILLS[0];
}

const STARTS = /[\p{L}\p{N}]/u;

/** The first letter of a name's first and last words ("Sam Lee" → "SL", "Sam" → "S"); undefined for a name with no letter or digit. */
export function initialsOf(name: string | undefined): string | undefined {
  const starts = (name ?? "")
    .split(/\s+/u)
    .map((word) => Array.from(word.normalize("NFC")).find((char) => STARTS.test(char)))
    .filter((char) => char !== undefined);
  const first = starts[0];
  const last = starts.length > 1 ? starts.at(-1) : undefined;
  // one character each: "ß" upper-cases to two
  const upper = (char: string | undefined) => (char === undefined ? "" : (Array.from(char.toUpperCase())[0] ?? char));
  return first === undefined ? undefined : `${upper(first)}${upper(last)}`;
}
