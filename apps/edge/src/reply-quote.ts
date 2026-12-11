// The message a reply answers when it carries its quote lines and names no message (an app of an earlier build, or a row the app could not name).
// The quote only selects: it is matched against your Sylo's own messages in the thread, newest first, by the comparison the apps quote by: a quote
// without an ellipsis is a message's whole words, one with it the start of a longer message's (`quotesMessage`). It never names a message of the person's, one of another thread, or one the
// quote does not open, and no word of the quote itself reaches the check of who asked: what comes back is the stored message.
import { quotesMessage } from "@sylo/loop/quote";
import type { Committed, SyloMessage } from "@sylo/loop/store";

/** The newest message of your Sylo's before `before` (a seq) among `thread`'s messages, oldest first, that `quote` names; undefined when it opens none. */
export function quotedReply(thread: readonly Committed[], before: number, quote: string): Committed<SyloMessage> | undefined {
  return thread.findLast((each): each is Committed<SyloMessage> => each.seq < before && each.from === "sylo" && quotesMessage(quote, each.text));
}
