/**
 * Words the person sent to a session of their own, and the transcript's line that says them. The words show at once as the person's bubble; the host
 * writes them into the session's transcript as `you said: <words>` once the program takes them, and that line is the same words, so the bubble goes
 * when the line comes and the words are never in the thread twice. Matched by text: the host cuts a long turn at a word with `…` and keeps a line's
 * breaks as one space.
 */
import { ATTACHED_ALONE, sameWords } from "@sylo/protocol/client/remote-said";

import type { Piece } from "./harness";
import { type Sent, splitBlocks } from "./model";

export { sameWords };

/**
 * Whether a line's `you` piece is the words of this send. A piece with `files` is a line of no words but the lead (`ATTACHED_ALONE`) and the note, which a send of
 * pictures alone is, and so is one whose words were the lead itself; any other line is matched by its words (`sameWords`),, and a send of no words that is still
 * waiting also takes the lead with no note (any other lead with no note is the person's own typed words).
 */
function settles(sent: string, piece: Extract<Piece, { kind: "you" }>): boolean {
  const mine = sent.replace(/\s+/gu, " ").trim();
  // the host gives the lead back with its own note taken off: a send of no words that is still waiting is that line, whatever follows it (a typed lead has words, and is matched below)
  if (piece.files === undefined) return sameWords(sent, piece.text) || (mine === "" && piece.text === ATTACHED_ALONE);
  return mine === "" || mine === ATTACHED_ALONE;
}

/** What the person said in these lines, in order. */
export function saidIn(lines: readonly string[], parse: (block: string) => Piece | undefined): string[] {
  const said: string[] = [];
  for (const line of lines)
    for (const block of splitBlocks(line)) {
      const piece = parse(block);
      if (piece?.kind === "you") said.push(piece.text);
    }
  return said;
}

/** Words a line of the transcript took: the line's place among the lines read, the block of it that said them, and the words as they were sent. */
export interface Took {
  readonly at: number;
  readonly block: number;
  readonly sent: Sent;
}

/**
 * The words still waiting for their line, once `lines` (new in the transcript, after the words were sent) have come: a line that says words ends them,
 * the oldest first, one line for one send. `left` is the list as it was when nothing matched. `took` is each send a line took, with the place of that line, so
 * the line can stand for the bubble the person already sees (its picture, its place) and the words are not drawn twice.
 *
 * Two kinds of send never take a line: one that is `not_sent` (it leaves only by the person's Retry, so its words are never taken for an older line that says the same),
 * and, when `after` is given (the host's record number the lines read begin after), one made when the thread already held lines past it (`seen`, a line that
 * may predate it). `left` keeps those, in their place.
 */
export function settleSent(
  sent: readonly Sent[],
  lines: readonly string[],
  parse: (block: string) => Piece | undefined,
  after?: number,
): { readonly left: readonly Sent[]; readonly took: readonly Took[] } {
  if (sent.length === 0 || lines.length === 0) return { left: sent, took: [] };
  const may = (each: Sent): boolean => each.state.kind !== "not_sent" && (after === undefined || (each.seen ?? 0) <= after);
  let left = sent;
  const took: Took[] = [];
  for (const [at, line] of lines.entries())
    for (const [block, text] of splitBlocks(line).entries()) {
      const piece = parse(text);
      if (piece?.kind !== "you") continue;
      const found = left.findIndex((each) => may(each) && settles(each.text, piece));
      if (found < 0) continue;
      took.push({ at, block, sent: left[found] as Sent });
      left = left.filter((_, i) => i !== found);
    }
  return { left: left.length === sent.length ? sent : left, took };
}
