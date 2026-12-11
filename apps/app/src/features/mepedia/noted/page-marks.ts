/**
 * Where a page's listed facts came from, said once: each source the rows rest on gets a letter, in the order the rows first name it, and each row
 * carries its source's letter. The list draws the letter at the end of a fact's words ("[a]") and names each source once under the rows, as an
 * encyclopedia's notes are lettered apart from its numbered references. A row whose fact names no source (one the person wrote) has no mark.
 *
 *   sourceMarks([{ id: "1", sources: [{ source: "S1" }] }, { id: "2", sources: [{ source: "S2" }] }, { id: "3", sources: [{ source: "S1" }] }])
 *   // { byLine: { 1: "a", 2: "b", 3: "a" }, sources: [{ source: "S1", letter: "a", count: 2 }, { source: "S2", letter: "b", count: 1 }] }
 */

export type MarkedSource = { readonly source: string; readonly letter: string; readonly count: number };
export type SourceMarks = { readonly byLine: ReadonlyMap<string, string>; readonly sources: readonly MarkedSource[] };

/** The letters, as an encyclopedia's notes run: a to z, then aa, ab, and on. */
export function markLetter(index: number): string {
  let n = Math.max(0, Math.floor(index));
  let out = "";
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/** The letter of each row's first source, and each source once with how many of the rows rest on it. */
export function sourceMarks(lines: readonly { readonly id: string; readonly sources?: readonly { readonly source: string }[] }[]): SourceMarks {
  const letters = new Map<string, string>();
  const counts = new Map<string, number>();
  const byLine = new Map<string, string>();
  for (const line of lines) {
    const source = line.sources?.[0]?.source;
    if (source === undefined) continue;
    let letter = letters.get(source);
    if (letter === undefined) {
      letter = markLetter(letters.size);
      letters.set(source, letter);
    }
    counts.set(source, (counts.get(source) ?? 0) + 1);
    byLine.set(line.id, letter);
  }
  return { byLine, sources: [...letters].map(([source, letter]) => ({ source, letter, count: counts.get(source) ?? 0 })) };
}
