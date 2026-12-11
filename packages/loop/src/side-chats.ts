// The main chat's way to the person's side chats: `sylo chat threads` and `sylo chat read`.
// What it hands over is words the person and your Sylo said in those chats; a tap, a card's answer or a paste is no one's words and comes back empty.
import type { SideChatMessage, SideChatRead, SideChatRow, SideChats } from "@sylo/cli/context";
import { chatWords } from "./person-record.ts";
import type { Around, SideThread } from "./store.ts";

/**
 * Whether a turn answering in `answeringIn` (undefined: the main chat) sees across chats. The one predicate every cross-chat read asks: only the main chat's turn.
 * A side chat's turn keeps every wall.
 */
export function seesSideChats(coordinates: boolean, answeringIn: string | undefined): boolean {
  return coordinates && answeringIn === undefined;
}

/** How much of a chat's last message `sylo chat threads` quotes, in characters. */
export const LAST_MESSAGE_CHARS = 120;
/** How much of one message `sylo chat read` quotes, in characters. */
export const READ_MESSAGE_CHARS = 400;

export interface SideChatsHost {
  /** The side threads the person has, in any order. */
  threads(): Promise<readonly SideThread[]>;
  /** The newest `count` messages of a thread, oldest first. */
  newest(thread: string, count: number): Promise<Around>;
  /** How many tasks are going in the thread now. */
  going(thread: string): number;
}

export const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
export const cut = (text: string, chars: number): string => {
  const line = oneLine(text);
  return line.length <= chars ? line : `${line.slice(0, chars - 1).trimEnd()}…`;
};

export function messagesOf(around: Around, chars: number): readonly SideChatMessage[] {
  return around.messages.map((message) => ({
    from: message.from === "person" ? ("them" as const) : ("you" as const),
    at: message.at,
    text: cut(chatWords(message) ?? "", chars),
  }));
}

/** The side chats as the commands read them: the threads that hold a message, newest activity first; one read by its id or its title. */
export function sideChats(host: SideChatsHost): SideChats {
  return {
    async threads(): Promise<readonly SideChatRow[]> {
      const rows: SideChatRow[] = [];
      for (const thread of await host.threads()) {
        const around = await host.newest(thread.thread, 1);
        const last = messagesOf(around, LAST_MESSAGE_CHARS).at(-1);
        const latest = around.messages.at(-1);
        if (!around.held || last === undefined || latest === undefined) {
          continue;
        }
        rows.push({ thread: thread.thread, title: thread.title ?? "", at: latest.at, going: host.going(thread.thread), last: last.text });
      }
      return rows.sort((a, b) => b.at - a.at);
    },
    async read(chat: string, last: number): Promise<SideChatRead> {
      const fits = chatsNamed(await host.threads(), chat);
      if (fits.length === 0) {
        return { found: "none" };
      }
      const [first] = fits;
      if (first === undefined || fits.length > 1) {
        return { found: "many", titles: fits.map((each) => each.title ?? each.thread) };
      }
      const around = await host.newest(first.thread, last);
      if (!around.held) {
        return { found: "none" };
      }
      return { found: "one", title: first.title ?? "", thread: first.thread, messages: messagesOf(around, READ_MESSAGE_CHARS), more: around.moreBefore };
    },
  };
}

/** The side chats a name fits: the one whose id it is, else those titled exactly that (case ignored), else those whose title holds it. */
function chatsNamed(all: readonly SideThread[], name: string): readonly SideThread[] {
  const wanted = name.trim().toLowerCase();
  const titled = (each: SideThread): string => (each.title ?? "").trim().toLowerCase();
  for (const fits of [all.filter((each) => each.thread === name.trim()), all.filter((each) => titled(each) === wanted)]) {
    if (fits.length > 0) {
      return fits;
    }
  }
  return wanted === "" ? [] : all.filter((each) => titled(each).includes(wanted));
}
