// The message a reply answers, found among the rows this device holds, so a tap on the quote over a reply goes to it (client protocol, rules 261
// and 640). A reply that names the message by id goes to that one, however many others open with the same words; one that names none (a reply
// from before ids, or your Sylo's own) goes to the latest earlier message whose words the quote opens, as the line over the quote reads it.
import { rowHolds } from "./legacy-split";
import { plainText, splitReply, whoseQuoteBefore } from "./reply";

/** A row as finding the message goes: yours (`id` is `p:` and the id of the message) or your Sylo's (`serverId` is `s:` and its id). */
export type RepliedRow = {
  readonly kind: string;
  readonly id: string;
  readonly serverId?: string;
  readonly serverIds?: readonly string[];
  readonly text?: unknown;
  readonly seq?: number;
  readonly replyToId?: string;
};

/** Words as a quote is matched by: plain, on one line, in lower case, without the "…" a long quote is cut with. */
function comparable(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim().toLowerCase().replace(/…$/, "");
}

/** The row of the message with the id `messageId`: your own (`p:`) or your Sylo's (`s:`). */
function rowNamed<R extends RepliedRow>(rows: readonly R[], messageId: string): R | undefined {
  return rows.find((row) => (row.kind === "user" || row.kind === "assistant") && rowHolds(row, { messageId }));
}

/**
 * The row of the message the row `id` answers, among `rows` (oldest first), or null when this device doesn't hold it. By the id the reply names;
 * a reply that names none is found by the quote's words in the rows before it. One that names a message this device doesn't hold is never
 * guessed at from the words, which another message may open with too.
 */
export function repliedRow<R extends RepliedRow>(rows: readonly R[], id: string): R | null {
  const at = rows.findIndex((row) => row.id === id);
  const reply = rows[at];
  if (reply === undefined || typeof reply.text !== "string") return null;
  const { quote } = splitReply(reply.text);
  if (quote === null) return null;
  if (reply.replyToId !== undefined) return rowNamed(rows, reply.replyToId) ?? null;
  const start = comparable(quote);
  if (start === "") return null;
  for (let i = at - 1; i >= 0; i--) {
    const each = rows[i];
    if (each === undefined || typeof each.text !== "string" || (each.kind !== "user" && each.kind !== "assistant")) continue;
    if (comparable(splitReply(each.text).body).startsWith(start)) return each;
  }
  return null;
}

/** Whose message the row `id` answers: the one it names by id, which its quote may be the middle of; a reply that names none goes by the quote's words. */
export function whoseAnswered(quote: string, rows: readonly RepliedRow[], id: string): "you" | "sylo" | null {
  const named = rows.find((row) => row.id === id)?.replyToId;
  if (named === undefined) return whoseQuoteBefore(quote, rows, id);
  const row = rowNamed(rows, named);
  return row === undefined ? null : row.kind === "user" ? "you" : "sylo";
}

/**
 * The words to look for when the message isn't held: the quote's first words, which a search takes (rule 509) and the message opens with.
 * Null for a quote with nothing to search for.
 */
export function wordsToFind(quote: string): string | null {
  const words = comparable(quote).split(" ").slice(0, 8).join(" ");
  return words.length >= 2 ? words : null;
}
