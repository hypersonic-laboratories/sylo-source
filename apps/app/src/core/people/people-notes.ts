// What this device keeps in its own store of an account's contacts, named in one place so that it goes with the account (backend API spec, rule 124). An
// iPhone's Keychain outlives the app, and these notes say whom the person knew.
//
// The store can't list its names. A note under the account alone is found by its kind; one under a contact too is found by a list of the contacts noted,
// which a contact is put in before its first note is written, so that a stop leaves a name with no note and never a note with no name.
import type { DeviceStore } from "../platform/device-store.ts";
import { inTurn } from "./turns.ts";

/** The notes with one for each contact: `sylo.people.<kind>.<account>.<contact>`. */
const OF_CONTACTS = ["pins", "talk"] as const;
/** The other notes of what the chats with contacts go by: `sylo.people.<kind>.<account>`. */
const OF_CHATS = ["talk-owed", "talk-turned", "talk-wrapped"] as const;
/** The links' own notes, of the same form. */
const OF_LINKS = ["cards", "hidden-photos", "notices", "outbox", "reads", "redemptions", "stopping", "unclaimed"] as const;

/** Every kind of note there is, by how it is named: people-notes.guard.test.ts holds the source to it. */
export const NOTE_KINDS: { readonly account: readonly string[]; readonly contact: readonly string[] } = {
  account: [...OF_CHATS, ...OF_LINKS, "noted"],
  contact: OF_CONTACTS,
};

function listKey(me: string): string {
  return `sylo.people.noted.${me}`;
}

/** The contacts this device has a note of. A list it can't read throws, so it is never written over; one that doesn't parse is none. */
async function contactsNoted(store: DeviceStore, me: string): Promise<readonly string[]> {
  const text = await store.get(listKey(me));
  try {
    const value: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];
  } catch {
    return [];
  }
}

/** Puts `contact` in the list, where it isn't yet: called before each write of a note of theirs, and what throws here keeps the note from being written. */
export function listContact(store: DeviceStore, me: string, contact: string): Promise<void> {
  const key = listKey(me);
  return inTurn(store, key, async () => {
    const noted = await contactsNoted(store, me);
    if (!noted.includes(contact)) {
      await store.set(key, JSON.stringify([...noted, contact]));
    }
  });
}

async function forget(store: DeviceStore, names: readonly string[]): Promise<void> {
  for (const name of names) {
    // once a change of the note under way is done
    await inTurn(store, name, () => store.delete(name));
  }
}

/** Deletes what the chats with `me`'s contacts go by here. The list goes last: a stop before that leaves the names of what is still there. */
export async function forgetChatNotes(store: DeviceStore, me: string): Promise<void> {
  const contacts = await contactsNoted(store, me);
  await forget(
    store,
    contacts.flatMap((contact) => OF_CONTACTS.map((kind) => `sylo.people.${kind}.${me}.${contact}`)),
  );
  await forget(store, [...OF_CHATS.map((kind) => `sylo.people.${kind}.${me}`), listKey(me)]);
}

/** Deletes every note this device keeps of `me`'s contacts and links, `me` base64url. Safe to run again after a stop. */
export async function forgetPeopleNotes(store: DeviceStore, me: string): Promise<void> {
  await forget(
    store,
    OF_LINKS.map((kind) => `sylo.people.${kind}.${me}`),
  );
  await forgetChatNotes(store, me);
}
