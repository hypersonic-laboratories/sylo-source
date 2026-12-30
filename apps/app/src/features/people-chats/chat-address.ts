/**
 * The address of a chat's screen, and back. An account id is never part of an address, so a chat goes by its contact's record id, which is random; one whose
 * contact is gone (removed, and the chat can still be read) goes by a number that means nothing outside the session's chats: they go with a sign-out, so an
 * old address leads nowhere in the next session.
 */
import type { Href } from "expo-router";

import type { Chats } from "@/core/chats/face";
import { DESKTOP } from "@/nav/desktop";
import { BROWSER_SHELL } from "./browser-shell";
import type { ChatPeople } from "./chat-people";

/**
 * Where the list and one chat stand: over the app on a phone (app/chats), and in the desktop app's window and a browser inside Chat, in the main column
 * beside the sidebar (app/(app)/chat/people), so the rail, the sidebar and the title row stay. The sheets (a new message, a new group, an invite, a group's page) are
 * over the app on both.
 */
export const CHATS_PATH = DESKTOP || BROWSER_SHELL ? "/chat/people" : "/chats";
export const CHATS_HREF = CHATS_PATH as Href;
export const NEW_MESSAGE_HREF = "/chats/new" as Href;

const PREFIX = "chat-";

/** The numbers given to chats with no contact, both ways, for one session's chats. */
interface Numbered {
  readonly refs: Map<string, string>;
  readonly accounts: Map<string, string>;
}
const kept = new WeakMap<Chats, Numbered>();

function numberedOf(chats: Chats): Numbered {
  let numbered = kept.get(chats);
  if (numbered === undefined) {
    numbered = { refs: new Map(), accounts: new Map() };
    kept.set(chats, numbered);
  }
  return numbered;
}

/** The last part of a chat's address. */
export function chatRef(chats: Chats, account: string, people: Pick<ChatPeople, "of">): string {
  const contact = people.of(account);
  if (contact !== undefined) return contact.id;
  const { refs, accounts } = numberedOf(chats);
  const known = refs.get(account);
  if (known !== undefined) return known;
  const ref = `${PREFIX}${refs.size + 1}`;
  refs.set(account, ref);
  accounts.set(ref, account);
  return ref;
}

export function chatHref(chats: Chats, account: string, people: Pick<ChatPeople, "of">): Href {
  return `${CHATS_PATH}/${encodeURIComponent(chatRef(chats, account, people))}` as Href;
}

/** Whose chat an address names, or undefined for one that names none in these chats. */
export function accountOf(chats: Chats, ref: string, people: Pick<ChatPeople, "byId">): string | undefined {
  return kept.get(chats)?.accounts.get(ref) ?? people.byId(ref)?.account;
}
