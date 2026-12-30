/**
 * The addresses of a group's screens, and back. A group goes by the random part of its chat's name (`g.` and 22 characters), which names nobody: no account id
 * is ever part of an address. A new group may be seeded with a name and the contacts to pick, by their contact records' own random ids.
 */
import type { Href } from "expo-router";

import { CHATS_PATH } from "./chat-address";

const NAME = /^g\.([A-Za-z0-9_-]{22})$/;
const REF = /^[A-Za-z0-9_-]{22}$/;

export const NEW_GROUP_PATH = "/chats/groups/new";
export const NEW_GROUP_HREF = NEW_GROUP_PATH as Href;

/** The last part of a group's addresses; undefined for what is no group's name. */
export function groupRef(chat: string): string | undefined {
  return NAME.exec(chat)?.[1];
}

/** The group an address names, or undefined for one that names none. */
export function groupOf(ref: string): string | undefined {
  return REF.test(ref) ? `g.${ref}` : undefined;
}

const under = (path: string, chat: string): Href => `${path}${encodeURIComponent(groupRef(chat) ?? "")}` as Href;

/** The group's chat: where one chat with a person stands (./chat-address.ts `CHATS_PATH`). */
export const groupHref = (chat: string): Href => under(`${CHATS_PATH}/groups/`, chat);
/** The group's page: its name, its people, alerts, leaving. */
export const groupPageHref = (chat: string): Href => under("/chats/groups/page/", chat);
/** An invite, before joining. */
export const inviteHref = (chat: string): Href => under("/chats/groups/invite/", chat);

/** A new group, with a name and the contacts to pick already in it: "Start a new group with these people". */
export function newGroupHref(seed: { readonly name?: string | undefined; readonly contacts: readonly string[] }): Href {
  const params: Record<string, string> = {};
  if (seed.name !== undefined && seed.name.trim() !== "") params.name = seed.name;
  if (seed.contacts.length > 0) params.with = seed.contacts.join(",");
  return { pathname: NEW_GROUP_PATH, params } as Href;
}

/** The contact ids a new group's address was seeded with. */
export function seededContacts(param: string | string[] | undefined): readonly string[] {
  const all = (Array.isArray(param) ? param.join(",") : (param ?? "")).split(",");
  return [...new Set(all.map((each) => each.trim()).filter((each) => each !== ""))];
}
