/**
 * The person's contacts by account, for the screens of their chats: a chat says who it is with by account, and the name and the photo come from the contact.
 * Read again only when a step that may change them ran, and what was read last is drawn at once by the next screen, so a chat opens with its name on it.
 */
import { useEffect, useState } from "react";

import type { PeopleContact } from "@/core/people/contact-store";
import type { People } from "@/core/people/people";
import { useSession } from "@/session/session";

/** What a chat's screens draw of a contact. */
export type PersonFace = Pick<PeopleContact, "id" | "account" | "name" | "photo">;

export interface ChatPeople {
  /** The contacts were read since the app started. */
  readonly isRead: boolean;
  /** In the order of their names. */
  readonly all: readonly PersonFace[];
  of(account: string): PersonFace | undefined;
  /** By the contact record's own random id, the one an address may carry. */
  byId(id: string): PersonFace | undefined;
}

export function chatPeople(contacts: readonly PersonFace[], isRead: boolean): ChatPeople {
  const accounts = new Map(contacts.map((each) => [each.account, each]));
  const ids = new Map(contacts.map((each) => [each.id, each]));
  const all = [...contacts].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  return { isRead, all, of: (account) => accounts.get(account), byId: (id) => ids.get(id) };
}

const NOBODY = chatPeople([], false);
/** What was read last, for as long as the session it was read in is there. */
const kept = new WeakMap<object, ChatPeople>();

export function useChatPeople(): ChatPeople {
  const people = useSession((s) => s.links);
  return useContactsOf(people);
}

export function useContactsOf(people: Pick<People, "contacts" | "contactsStamp" | "subscribe"> | undefined): ChatPeople {
  const [read, setRead] = useState<{ readonly from: object; readonly people: ChatPeople } | undefined>(undefined);
  useEffect(() => {
    if (people === undefined) return;
    let on = true;
    let at: number | undefined;
    const load = async () => {
      const stamp = people.contactsStamp();
      if (stamp === at) return;
      at = stamp;
      const next = await people.contacts().catch(() => undefined);
      if (next?.state !== "ready") {
        // a read that failed keeps what is shown, and the next change of theirs reads again
        at = undefined;
        return;
      }
      const all = chatPeople(next.contacts, true);
      kept.set(people, all);
      if (on) setRead({ from: people, people: all });
    };
    void load();
    const stop = people.subscribe(() => void load());
    return () => {
      on = false;
      stop();
    };
  }, [people]);
  if (people === undefined) return NOBODY;
  return read?.from === people ? read.people : (kept.get(people) ?? NOBODY);
}

const NO_BLOCKS: ReadonlySet<string> = new Set();

/**
 * The accounts the person blocked as contacts, by the names the people path keeps for them (the people spec, rule 59): a chat with one of them is off the list
 * and stays off it, so the Chats page shows it nowhere, not among the hidden ones either (the chats spec, rule 25). Read again with every step that may change
 * the contacts, a block and an unblock among them; none until it was read, and none where it can't be.
 */
export function useBlockedOf(people: Pick<People, "blockedNames" | "contactsStamp" | "subscribe"> | undefined): ReadonlySet<string> {
  const [read, setRead] = useState<{ readonly from: object; readonly accounts: ReadonlySet<string> } | undefined>(undefined);
  useEffect(() => {
    if (people === undefined) return;
    let on = true;
    let at: number | undefined;
    const load = async () => {
      const stamp = people.contactsStamp();
      if (stamp === at) return;
      at = stamp;
      const names = await people.blockedNames().catch(() => undefined);
      if (names === undefined) {
        at = undefined;
        return;
      }
      if (on) setRead({ from: people, accounts: new Set(names.keys()) });
    };
    void load();
    const stop = people.subscribe(() => void load());
    return () => {
      on = false;
      stop();
    };
  }, [people]);
  return people !== undefined && read?.from === people ? read.accounts : NO_BLOCKS;
}
