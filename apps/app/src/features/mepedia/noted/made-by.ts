/**
 * The one definition of what an import brought, read by every screen that counts it (the Importing view, the bar, the chat card, the Sources row,
 * Forget, the Mepedia lists). It is made of the notes this device holds, the same list Mepedia draws, so no two screens can say two numbers.
 *
 *   factsMadeBy(lines, source)   // notes that exist now, are not faded, and whose FIRST citation is the source
 *   alreadyThere(lines, source)  // notes that exist now, are not faded, and cite the source but not first
 *   heldLines(state)             // the held notes, or nothing before they have been read
 *
 * The protocol's `extraction.facts` and `extraction.same` are progress numbers: they count writes, including a replacement and a note the tidy
 * later archived, so they are shown only while an import is being read and never once it is done.
 */
import type { NotedLine, NotedState } from "./source";

/** Facts an import brought: held, not faded (archived), and first cited from `source`. */
export function factsMadeBy(lines: readonly NotedLine[], source: string): NotedLine[] {
  return lines.filter((line) => line.faded !== true && line.sources?.[0]?.source === source);
}

/** Facts already there that an import said again: held, not faded, and citing `source` but not first. */
export function alreadyThere(lines: readonly NotedLine[], source: string): NotedLine[] {
  return lines.filter((line) => line.faded !== true && line.sources?.[0]?.source !== source && line.sources?.some((ref) => ref.source === source) === true);
}

/**
 * The notes held, or nothing while they have not been read yet (a count made before then would be a different number from the one the notes give).
 * A read that is under way over notes already held keeps them.
 */
export function heldLines(state: Pick<NotedState, "status" | "lines">): readonly NotedLine[] | undefined {
  if (state.lines.length > 0) return state.lines;
  return state.status === "ready" || state.status === "checking" || state.status === "loadingMore" ? state.lines : undefined;
}
