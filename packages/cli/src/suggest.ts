// Suggestions for a mistyped namespace, action or flag: the closest catalogue names, few and short, so a hint stays one line.

export const MAX_SUGGESTIONS = 3;
// Catalogue names are at most 32 code points; a longer word is never within reach of one, and capping it bounds the work.
const MAX_WORD = 40;

/** Up to three of `names` close to `word`: within a small edit distance, or starting with it. Closest first, then by name. */
export function suggest(word: string, names: Iterable<string>): string[] {
  const typed = word.toLowerCase();
  if (typed.length === 0 || typed.length > MAX_WORD) {
    return [];
  }
  const reach = Math.min(3, Math.max(1, Math.floor(typed.length / 3)));
  const scored: { readonly name: string; readonly distance: number }[] = [];
  for (const name of new Set(names)) {
    const isPrefix = typed.length >= 3 && name.startsWith(typed);
    const distance = Math.abs(name.length - typed.length) > reach ? reach + 1 : editDistance(typed, name);
    if (distance <= reach || isPrefix) {
      scored.push({ name, distance });
    }
  }
  scored.sort((a, b) => a.distance - b.distance || compare(a.name, b.name));
  return scored.slice(0, MAX_SUGGESTIONS).map((entry) => entry.name);
}

/** "a", "a or b", "a, b or c"; or with "and". */
export function listWords(words: readonly string[], last: "and" | "or"): string {
  if (words.length <= 1) {
    return words.join("");
  }
  return `${words.slice(0, -1).join(", ")} ${last} ${words.at(-1)}`;
}

// Optimal string alignment distance: insertions, deletions, substitutions and swaps of two neighbours each cost one.
export function editDistance(a: string, b: string): number {
  let before: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, (before[j - 2] ?? 0) + 1);
      }
      current.push(best);
    }
    before = previous;
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function compare(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
}
