/**
 * Every word of the person's groups: a group's row in the list, an invite before joining, what stands in a message's place, over the box or in its place,
 * a step that didn't go, the group's page, and what a screen reader hears. Pure, so each state's words are tested as they are. A message's own words pass
 * through here and are never logged.
 */
import { plural, t } from "@lingui/core/macro";

import type { GroupAlerts, GroupEvent, GroupLastLine, GroupStepKind, ListedGroup, OpenGroupView } from "@/core/chats/face";
import type { ChatPeople } from "./chat-people";
import { cutWords, listTime, SPOKEN_LINE } from "./chat-words";
import { memberFace, memberShort, memberShortSpoken } from "./group-people";
import type { GroupPlaceRow } from "./group-rows";

/** A group's name, or what stands for it before this phone opened one. */
export function groupName(name: string | undefined): string {
  const said = name?.trim();
  return said ? said : t`Unnamed group`;
}

/** "a", "a and b", "a, b and c". Hermes has no Intl.ListFormat, so the joining words are messages. */
export function listed(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  const rest = items.slice(0, -1).join(", ");
  const last = items.at(-1) ?? "";
  return t`${rest} and ${last}`;
}

/** What a group's newest message is called on its row: "Kim: And ice", "You: Noon", "~Priya removed a message". `who` is its sender in a sentence. */
export function groupLastWords(last: GroupLastLine, who: string): string {
  switch (last.as) {
    case "words": {
      const words = last.words.replace(/\s+/gu, " ").trim();
      return last.mine ? t`You: ${words}` : `${who}: ${words}`;
    }
    case "removed":
      return last.mine ? t`You removed a message` : t`${who} removed a message`;
    case "blocked":
      return t`Message from someone you blocked`;
    case "other":
      return last.mine ? t`You sent a message` : t`New message`;
  }
}

/** A group's second line in the list: where the person stands when they are out, else its newest message, else how its alerts are when they aren't all. */
export function groupRowLine(
  group: Pick<ListedGroup, "state" | "alerts" | "last" | "people" | "joining">,
  people: Pick<ChatPeople, "of">,
  isSpoken = false,
): string | undefined {
  if (group.joining === true) return t`Joining…`;
  const last = group.last;
  if (group.state !== "member" || last === undefined) return groupLine(group);
  const ownName = group.people?.find((each) => each.account === last.from)?.ownName;
  const face = memberFace(last.from, ownName, people);
  // a screen reader hears the mark of a name that is only its member's own word in words, where the row shows "~"
  return groupLastWords(last, isSpoken ? memberShortSpoken(face) : memberShort(face));
}

/** Who came, went or changed something, said small between the messages. `by` and `of` are what each is called in a sentence; `mine`, that it is the person. */
export function eventWords(
  kind: GroupEvent["kind"],
  by: { readonly name: string; readonly mine: boolean },
  of: { readonly name: string; readonly mine: boolean },
): string {
  const [who, whom] = [by.name, of.name];
  switch (kind) {
    case "join":
      return of.mine ? t`You joined` : t`${whom} joined`;
    case "leave":
      return of.mine ? t`You left` : t`${whom} left`;
    case "remove":
      if (of.mine) return t`${who} took you out`;
      return by.mine ? t`You took ${whom} out` : t`${who} took ${whom} out`;
    case "rename":
      return by.mine ? t`You renamed the group` : t`${who} renamed the group`;
    case "admin":
      if (of.mine) return t`${who} made you an admin`;
      return by.mine ? t`You made ${whom} an admin` : t`${who} made ${whom} an admin`;
  }
}

/** A group's second line in the list: where the person stands when they are out, or how its alerts are when they aren't all. */
export function groupLine(group: Pick<ListedGroup, "state" | "alerts">): string | undefined {
  switch (group.state) {
    case "left":
      return t`You left`;
    case "removed":
      return t`You were taken out`;
    case "member":
      return group.alerts === "mentions" ? t`Alerts for mentions only` : group.alerts === "off" ? t`Alerts off` : undefined;
    default:
      return undefined;
  }
}

/** What a screen reader hears for a group's row. */
export function groupSpoken(group: ListedGroup, now: number, line: string | undefined = groupLine(group)): string {
  const unread = group.unread > 0 ? plural(group.unread, { one: "# new message", other: "# new messages" }) : undefined;
  const said = line === undefined ? undefined : cutWords(line, SPOKEN_LINE);
  return [t`${groupName(group.name)}, group`, unread, said, group.at > 0 ? listTime(group.at, now) : undefined].filter((part) => part !== undefined).join(", ");
}

/** An invite's line in the list. */
export const invitedBy = (by: string): string => t`${by} invited you`;

/**
 * Who is in a group before joining (rule 41), in two sentences: who invited the person, and the members who are their contacts with how many others there are.
 * `contacts` leaves out the one who invited them, who is named first.
 */
export function inviteWords(by: string, contacts: readonly string[], others: number): readonly string[] {
  const first = t`${by} invited you.`;
  if (contacts.length === 0) {
    if (others === 0) return [first];
    return [first, plural(others, { one: "One other person is in it.", other: "# other people are in it." })];
  }
  const names = listed(contacts);
  if (others === 0) return [first, contacts.length === 1 ? t`${names} is in it.` : t`${names} are in it.`];
  const rest = contacts.join(", ");
  return [first, plural(others, { one: `${rest} and one other are in it.`, other: `${rest} and # others are in it.` })];
}

/** What stands in a message's place in a group. `first` is what its sender is called in a sentence. */
export function groupPlaceWords(row: Pick<GroupPlaceRow, "is" | "mine">, first: string): string {
  switch (row.is) {
    case "later":
      return t`Can’t check this message yet`;
    case "unchecked":
      return t`This message couldn’t be checked`;
    case "update":
      return t`Update Sylo to see this message`;
    case "unopened":
      return t`Can’t open this message`;
    case "removed":
      return row.mine ? t`You removed a message` : t`${first} removed a message`;
    case "blocked":
      return t`Message from someone you blocked`;
  }
}

/** Said once where a member's account is gone. */
export const goneWords = (first: string): string => t`${first} isn’t connected any more`;

/** What a screen reader hears for a message in a group: who, their words, what it answers, and what became of it. */
export function groupMessageSpoken(
  who: string,
  words: string,
  answered: { readonly who: string; readonly words: string } | undefined,
  state: string | undefined,
): string {
  const answer = answered === undefined ? undefined : t`In answer to ${answered.who}: ${answered.words}`;
  return [`${who}: ${words}`, answer, state].filter((part) => part !== undefined).join(". ");
}

/** What stands in the box's place when nothing may be sent (rule 49's table), a sentence to a line. */
export function sendsNotWords(sendsNot: NonNullable<OpenGroupView["sendsNot"]>): readonly string[] {
  switch (sendsNot) {
    case "note":
      return [t`Can’t send here yet.`, t`Sylo keeps trying.`];
    case "line":
      return [t`Someone in this group started over.`, t`Link with them again to go on.`];
    case "closed":
      return [t`This group was closed.`, t`You can still read it.`];
    case "out":
      return [t`You’re not in this group any more.`, t`You can still read it.`];
    case "broken":
      return [t`Something in this group doesn’t match.`, t`Don’t trust what’s new.`];
    case "update":
      return [t`Update Sylo to go on with this group`];
    case "waits":
      return [t`Getting the group ready.`];
  }
}

/** A group's page in a browser, under what it may do there: what it can't is done on the person's phone or computer (the chats spec, rule 55.4). */
export const groupElsewhereWords = (): string =>
  t`To rename this group, add people, change your name in it or leave, use the Sylo app on your phone or computer.`;

/** Over the box, while members are left out of the keys (rule 44): they get messages again once their new keys are in. */
export function leftOutWords(firsts: readonly string[]): readonly string[] {
  if (firsts.length === 0) return [];
  if (firsts.length === 1) {
    const first = firsts[0] as string;
    return [t`${first} can’t get messages right now.`];
  }
  return [plural(firsts.length, { one: "# person here can’t get messages right now.", other: "# people here can’t get messages right now." })];
}

/** What a step of the person's that didn't go is said as: what didn't happen, then why, where the code says. */
export function stepWords(kind: GroupStepKind, failed: string): readonly string[] {
  const what = stepWhat(kind);
  const why = stepWhy(failed);
  return why === undefined ? [what] : [what, why];
}

function stepWhat(kind: GroupStepKind): string {
  switch (kind) {
    case "make":
      return t`The group couldn’t be made.`;
    case "invite":
      return t`Someone couldn’t be invited.`;
    case "join":
      return t`You couldn’t join.`;
    case "decline":
      return t`The invite couldn’t be turned down.`;
    case "leave":
      return t`You couldn’t leave the group.`;
    case "remove":
      return t`Someone couldn’t be taken out.`;
    case "admin":
      return t`Someone couldn’t be made an admin.`;
    case "rename":
      return t`The group couldn’t be renamed.`;
    case "name":
      return t`Your name here couldn’t be changed.`;
    case "card":
      return t`Your new keys couldn’t be given to this group.`;
  }
}

function stepWhy(failed: string): string | undefined {
  switch (failed) {
    case "group_full":
      return t`A group can have 20 people at most.`;
    case "too_many_groups":
      return t`You’re in 50 groups, the most there can be.`;
    case "not_contact":
    case "no_contact":
      return t`Only your contacts can be invited.`;
    case "in_group":
      return t`They’re already in it.`;
    case "not_allowed":
      return t`Only an admin can do that.`;
    case "closed":
      return t`This group was closed.`;
    case "day_full":
      return t`That’s too many changes for one day. Try again tomorrow.`;
    case "line_started_over":
      return t`They started over. Link with them again first.`;
    default:
      return undefined;
  }
}

/** "5 people". */
export const peopleWords = (count: number): string => plural(count, { one: "# person", other: "# people" });

/** The alerts' choices, each with a context: "All" and "Off" are other words elsewhere. */
export function alertsLabel(alerts: GroupAlerts): string {
  switch (alerts) {
    case "all":
      return t({ message: "All", context: "a group's alerts" });
    case "mentions":
      return t({ message: "Mentions", context: "a group's alerts" });
    case "off":
      return t({ message: "Off", context: "a group's alerts" });
  }
}

/** A member's small line on the group's page. */
export function memberNote(member: { readonly mine: boolean; readonly admin: boolean; readonly gone: boolean; readonly leftOut: boolean }): string | undefined {
  if (member.gone) return t`Not connected any more`;
  if (member.leftOut) return t`Can’t get messages right now`;
  return member.admin ? t`Admin` : undefined;
}

/** Said when some of those picked couldn't be invited, by name. */
export function notInvitedWords(names: readonly string[]): string {
  const list = listed(names);
  return t`Couldn’t invite ${list}.`;
}

/** What the confirm over taking someone out says. */
export function takeOutWords(first: string, isInvite: boolean): { readonly title: string; readonly body: string } {
  return isInvite
    ? { title: t`Take back ${first}’s invite?`, body: t`They won’t be able to join with it.` }
    : { title: t`Take ${first} out?`, body: t`They won’t see new messages here.` };
}

/** What the confirm over leaving says. */
export function leaveWords(group: string): { readonly title: string; readonly body: string } {
  return { title: t`Leave ${group}?`, body: t`You won’t get new messages from it. What you have stays on this phone.` };
}

/** The line the group's page has when no admin is left (rule 47). */
export const noAdminWords = (): string => t`This group has no admin. Nobody can add people, take them out or rename it.`;

/** A group's list row a screen reader hears beside its count, and the line under its spoken name, cut as a chat's is. */
export const spokenLine = (words: string): string => cutWords(words, SPOKEN_LINE);
