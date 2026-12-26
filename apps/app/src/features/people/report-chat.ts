/**
 * A report from a chat (the chats spec, rule 35): whom the chat's address names, and what may go with the report, read from the chat as this phone holds it. The
 * address is the chat screen's (features/people-chats/chat-address.ts), never an account id. Where the session has no chats, as until they are switched on and on
 * the web and the desktop, there is nobody and nothing: the sheet draws no part of a chat and sends none.
 */
import type { ReportedChat } from "@/core/chats/face";
import type { ChatPart } from "@/core/feedback/feedback";
import type { ItemsRead } from "@/core/people/report-items";
import { accountOf } from "@/features/people-chats/chat-address";
import { useSession } from "@/session/session";
import { chatItems, chatPart } from "./report";

/** Whether the session has chats, so a report can be made from one. */
export const hasChats = (): boolean => useSession.getState().chats !== undefined;

/** The account whose chat the address `ref` names, with the person's own name for them; none for one that names no chat here. */
export async function chatAccount(ref: string | undefined): Promise<{ readonly account: string; readonly name: string | undefined } | undefined> {
  const { chats, links } = useSession.getState();
  if (ref === undefined || chats === undefined) return undefined;
  const view = links === undefined ? undefined : await links.load();
  const contacts = view?.state === "ready" ? view.contacts : [];
  const account = accountOf(chats, ref, { byId: (id) => contacts.find((each) => each.id === id) });
  return account === undefined ? undefined : { account, name: contacts.find((each) => each.account === account)?.name };
}

/** What a report from the chat with `account` may carry, of the row `key` or of the person; the chat is let go once it is read. */
export function chatReported(account: string | undefined, key: string | undefined): ReportedChat | undefined {
  const chat = account === undefined ? undefined : useSession.getState().chats?.open(account);
  try {
    return chat?.reported(key);
  } finally {
    chat?.close();
  }
}

/**
 * The reads of a chat's messages for one sheet, each tied to the list it gave: what goes is the part of the read on screen, never of a later or an earlier one.
 * The sheet's switch lets a read go that ended after another began (./report-items.ts), so a part kept aside could be another read's than the list shown.
 */
export function chatReads(): { read(chat: ReportedChat | undefined): ItemsRead; partOf(read: ItemsRead | undefined): ChatPart | undefined } {
  const parts = new WeakMap<ItemsRead, ChatPart>();
  return {
    read: (chat) => {
      const listed = chatItems(chat);
      if (chat !== undefined && listed.ok) {
        parts.set(listed, chatPart(chat));
      }
      return listed;
    },
    partOf: (read) => (read === undefined ? undefined : parts.get(read)),
  };
}
