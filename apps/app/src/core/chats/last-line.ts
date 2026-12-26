// A chat's last line in the list (./face.ts, `LastLine`). The list's row has no word in it (the chats spec, rule 29): it says who wrote the newest message
// and when. The words are the ones this phone read and checked itself, as the chat has them while it is open, and otherwise as they lie in the store.
import type { ChatListRow } from "@sylo/protocol/chat";
import type { LastLine } from "./face.ts";
import { type ChatPlace, pageOf, standsAs } from "./held-chat.ts";
import type { ChatView } from "./open-chat.ts";

export interface LastOf {
  readonly last: LastLine;
  /** When it was written, by the chat's clock. */
  readonly at: number;
}

/** A message as either says it: its words, or what stands in their place. */
interface Line {
  readonly mine: boolean;
  readonly at: number;
  readonly as: string;
  readonly words?: string;
}

/** What this phone has of a chat's messages: the newest one, and what stands at a place, none for one it doesn't have. */
interface Lines {
  readonly newest: number;
  readonly line: (seq: number) => Line | undefined;
}

export const linesOpen = (view: ChatView): Lines => ({
  newest: view.newest,
  line: (seq) => {
    const line = view.line(seq);
    return line === undefined ? undefined : { ...line.shown, mine: line.mine, at: line.at };
  },
});

export function linesKept(place: Pick<ChatPlace, "head" | "messages">): Lines {
  const head = place.head();
  return {
    newest: head?.newest.seq ?? 0,
    line: (seq) => {
      const message = head === undefined || seq > head.newest.seq || seq < head.low ? undefined : place.messages(pageOf(seq))?.find((each) => each.seq === seq);
      if (head === undefined || message === undefined) {
        return;
      }
      const stands = standsAs(message, head);
      const { mine, at } = message;
      return typeof stands === "string" ? { mine, at, as: stands } : { mine, at, as: "words", words: stands.words };
    },
  };
}

/** The newest message at or before `seq` that a device of the person's shows: none that came while the two weren't linked (rule 25). 0 for none. */
function newestShown(seq: number, spans: ChatListRow["spans"]): number {
  const span = spans.find(([from, to]) => seq > from && seq <= to);
  return span === undefined ? seq : newestShown(span[0], spans);
}

/** What the list says where there are no words; anything else couldn't be checked, or not yet. */
const INSTEAD: Readonly<Record<string, Exclude<LastLine["as"], "words">>> = { unread_here: "unread_here", removed: "removed", unknown: "update" };

/** The last line of a chat by its row and by what this phone has of it; undefined for one with nothing to show. */
export function lastOf({ newest, spans }: Pick<ChatListRow, "newest" | "spans">, { newest: held, line }: Lines): LastOf | undefined {
  // the chat's own socket may be ahead of the list's
  const seq = newestShown(Math.max(newest?.seq ?? 0, held), spans);
  if (seq === 0) {
    return;
  }
  const { mine, at, as, words } = line(seq) ?? { mine: newest?.mine ?? false, at: newest?.at ?? 0, as: "unread_here" };
  if (words !== undefined) {
    return { last: { as: "words", mine, words }, at };
  }
  return { last: { as: INSTEAD[as] ?? "unchecked", mine }, at };
}
