/**
 * The rows of the Chats page: your Sylo, the people and groups, then the side chats, and what a search leaves of them. Invites to groups come first among
 * the people, each with Join and Not now. Pure: it is tested without a screen.
 */
import type { ChatsView, GroupInvitation, GroupsView, ListedChat, ListedGroup } from "@/core/chats/face";
import type { ChatPeople, PersonFace } from "./chat-people";
import { fullName, lastWords } from "./chat-words";
import { groupName, groupRowLine } from "./group-words";

export interface SideRow {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly unread: boolean;
}

export interface SyloRow {
  readonly name: string;
  readonly last?: { readonly words: string; readonly at: number };
  readonly unread: boolean;
}

export type ListRow =
  | { readonly is: "sylo"; readonly key: string; readonly sylo: SyloRow }
  | { readonly is: "label"; readonly key: string; readonly of: "people" | "hidden" | "side"; readonly hidden: number }
  | { readonly is: "chat"; readonly key: string; readonly chat: ListedChat; readonly person: PersonFace | undefined; readonly isHidden: boolean }
  | { readonly is: "group"; readonly key: string; readonly group: ListedGroup; readonly isHidden: boolean }
  | { readonly is: "invite"; readonly key: string; readonly invite: GroupInvitation }
  /** A contact with no chat yet, which only a search shows: a press opens one. */
  | { readonly is: "person"; readonly key: string; readonly person: PersonFace }
  | { readonly is: "note"; readonly key: string; readonly of: "none" | "shut" | "update" | "nothing" }
  | { readonly is: "side"; readonly key: string; readonly side: SideRow };

/** The states of a group the list shows: one the person is in, or was in and can still read. An invite shows from `invites`, checked; one turned down or ended doesn't. */
const LISTED_GROUP: ReadonlySet<ListedGroup["state"]> = new Set(["member", "left", "removed"]);
/** A group the list shows: by its state, or an invite the person joined whose join is on its way. */
const isListed = (group: ListedGroup): boolean => LISTED_GROUP.has(group.state) || group.joining === true;

/** Chats and groups in one list, the newest first; a group nobody wrote in yet goes by nothing, so it stands after them. */
function byTime(rows: readonly ListRow[]): ListRow[] {
  const at = (row: ListRow): number => (row.is === "chat" ? row.chat.at : row.is === "group" ? row.group.at : 0);
  return rows.toSorted((a, b) => at(b) - at(a));
}

/** Words as a search compares them: no case, no accents. */
const plain = (words: string): string => words.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** Whether every word looked for is somewhere in `words`. */
export function finds(looked: string, words: string): boolean {
  const said = plain(words);
  return plain(looked)
    .split(/\s+/u)
    .every((part) => said.includes(part));
}

export function listRows(facts: {
  readonly view: ChatsView;
  readonly people: ChatPeople;
  readonly sylo: SyloRow;
  readonly side: readonly SideRow[];
  readonly search: string;
  /** The chats taken off the list are on show, in the place of the others. */
  readonly showsHidden: boolean;
  /** The accounts the person blocked: their chats are shown nowhere, from the moment of the block, whatever the own object has said yet. */
  readonly blocked?: ReadonlySet<string>;
  /** The person's groups and the invites to show; none where there are no groups. */
  readonly groups?: GroupsView | undefined;
  /**
   * False in a browser, which starts no chat and joins nothing (the chats spec, rule 55.4): no invite is offered, and a search offers no contact to begin a
   * chat with. The person's phone or computer shows those.
   */
  readonly startsChats?: boolean;
}): readonly ListRow[] {
  const { people, sylo, side, showsHidden } = facts;
  const startsChats = facts.startsChats !== false;
  const listedGroups = (facts.groups?.groups ?? []).filter(isListed);
  const invites = startsChats ? (facts.groups?.invites ?? []) : [];
  const groupRow = (group: ListedGroup): ListRow => ({ is: "group", key: `group:${group.chat}`, group, isHidden: group.hidden });
  const inviteRow = (invite: GroupInvitation): ListRow => ({ is: "invite", key: `invite:${invite.chat}`, invite });
  const blocked = facts.blocked ?? new Set<string>();
  const isShown = (each: ListedChat): boolean => !blocked.has(each.account);
  const view = blocked.size === 0 ? facts.view : { ...facts.view, shown: facts.view.shown.filter(isShown), hidden: facts.view.hidden.filter(isShown) };
  const search = facts.search.trim();
  const chatRow = (chat: ListedChat, isHidden: boolean): ListRow & { is: "chat" } => ({
    is: "chat",
    key: `chat:${chat.account}`,
    chat,
    person: people.of(chat.account),
    isHidden,
  });
  const sideRow = (each: SideRow): ListRow => ({ is: "side", key: `side:${each.id}`, side: each });
  if (search !== "") {
    // a hidden chat is found too: hiding takes a chat off the list, not out of reach
    const chats = [...view.shown.map((each) => chatRow(each, false)), ...view.hidden.map((each) => chatRow(each, true))];
    const found = chats.filter(({ chat, person }) => finds(search, `${fullName(person?.name)} ${lastWords(chat.last, person?.name)}`));
    const listed = new Set(chats.map((each) => each.chat.account));
    // a new chat is offered only where the chats open, as ✎ is
    const others = view.stand !== "open" || !startsChats ? [] : people.all.filter((each) => !listed.has(each.account) && finds(search, fullName(each.name)));
    const groups = listedGroups.filter((each) => finds(search, `${groupName(each.name)} ${groupRowLine(each, people) ?? ""}`)).map(groupRow);
    const invited = invites.filter((each) => finds(search, groupName(each.name))).map(inviteRow);
    const persons: ListRow[] = [
      ...invited,
      ...byTime([...found, ...groups]),
      ...others.map((person): ListRow => ({ is: "person", key: `person:${person.account}`, person })),
    ];
    const sides = side.filter((each) => finds(search, each.title));
    const hasSylo = finds(search, `${sylo.name} ${sylo.last?.words ?? ""}`);
    if (!hasSylo && persons.length === 0 && sides.length === 0) return [{ is: "note", key: "note", of: "nothing" }];
    return [
      ...(hasSylo ? [{ is: "sylo", key: "sylo", sylo } as const] : []),
      ...(persons.length > 0 ? [{ is: "label", key: "label:people", of: "people", hidden: 0 } as const, ...persons] : []),
      ...(sides.length > 0 ? [{ is: "label", key: "label:side", of: "side", hidden: 0 } as const, ...sides.map(sideRow)] : []),
    ];
  }
  const hiddenGroups = listedGroups.filter((each) => each.hidden);
  const hidden = view.hidden.length + hiddenGroups.length;
  // the last hidden chat put back leaves an empty list behind: the others stand there again
  const isHidden = showsHidden && hidden > 0;
  const chats = isHidden
    ? byTime([...view.hidden.map((each) => chatRow(each, true)), ...hiddenGroups.map(groupRow)])
    : [...invites.map(inviteRow), ...byTime([...view.shown.map((each) => chatRow(each, false)), ...listedGroups.filter((each) => !each.hidden).map(groupRow)])];
  const isTrouble = view.stand === "shut" || view.stand === "update";
  const note = isTrouble ? (view.stand as "shut" | "update") : view.isRead && chats.length === 0 ? "none" : undefined;
  const hasPeople = view.stand !== "closed" && view.stand !== "starting" && (chats.length > 0 || note !== undefined || hidden > 0);
  return [
    { is: "sylo", key: "sylo", sylo },
    ...(hasPeople ? [{ is: "label", key: "label:people", of: isHidden ? "hidden" : "people", hidden } as const] : []),
    ...(hasPeople ? chats : []),
    ...(hasPeople && note !== undefined ? [{ is: "note", key: "note", of: note } as const] : []),
    ...(side.length > 0 ? [{ is: "label", key: "label:side", of: "side", hidden: 0 } as const, ...side.map(sideRow)] : []),
  ];
}
