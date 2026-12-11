/**
 * Where the helpers surface gets its helpers: the run book of the chat that is linked (features/things/run-link.ts), read for the chat on
 * screen through ./model.ts, so the icon in Chat's header and the sheet it opens can never disagree with Tasks about what is running. Nothing
 * here is a sample: the sample-data build's pretend session (./dev.ts) is a real chat store over a socket that never touches the network,
 * linked as a session links it.
 *
 *   const helpers = useChatHelpers();   // the main chat's, or the side chat on screen's
 *
 * TODO(the helpers wire): the run book's `going()` and `ended()` (features/things/runs.ts) copy `question`, `summary` and `parent` across
 * once the wire has them; ./model.ts reads them as `Extras` and needs no change. Until then a question is the helper's last message in the chat.
 */
import { useMemo } from "react";

import { useCurrentSideChat } from "@/features/sidechats/store";
import { useRuns } from "@/features/things/run-link";

import { type ChatHelpers, helpersFor, NO_HELPERS } from "./model";
import { chatKey } from "./sheet";

/** The chat on screen, as the sheet's state names it: "main", or the side chat's id. */
export function useChatKey(): string {
  return chatKey(useCurrentSideChat()?.id ?? null);
}

/** The last helpers worked out, and what from: every task card in a thread reads the same ones, and they are worked out once for all of them. */
type Book = Parameters<typeof helpersFor>[0];
type Written = Parameters<typeof helpersFor>[1];
let last: { book: Book; written: Written; thread: string | null; helpers: ChatHelpers } | undefined;

function helpersOnce(book: Book, written: Written, thread: string | null): ChatHelpers {
  if (book.going.length === 0 && book.ended.length === 0) return NO_HELPERS;
  if (last === undefined || last.book !== book || last.written !== written || last.thread !== thread) {
    last = { book, written, thread, helpers: helpersFor(book, written, thread) };
  }
  return last.helpers;
}

/** The helpers of the chat on screen. A run belongs to the chat that started it: the main chat's have no thread. */
export function useChatHelpers(): ChatHelpers {
  const thread = useCurrentSideChat()?.id ?? null;
  const book = useRuns((s) => s.book);
  const written = useRuns((s) => s.written);
  return useMemo(() => helpersOnce(book, written, thread), [book, written, thread]);
}
