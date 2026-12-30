/**
 * Who is who in a group, as its screens show them (the chats spec, rule 48). The person's own contact always goes by the name the person knows them by, from
 * their contact; anyone else by the name they gave themselves in the group, marked as their own word ("~Priya"), since anyone can give themselves any name;
 * a member with neither is "Someone". Nothing here trusts a name: who someone is goes by their account. Pure: it is tested without a screen.
 */
import { t } from "@lingui/core/macro";

import type { GroupMemberView, OpenGroupView } from "@/core/chats/face";
import type { ChatPeople } from "./chat-people";
import { fullName, shortName } from "./chat-words";

/** What a group's screens draw of one member. */
export interface MemberFace {
  readonly account: string;
  /** The name to show: their contact's, or the name they gave themselves. */
  readonly name: string | undefined;
  /** The name is only their own word: they aren't the person's contact. */
  readonly isOwnWord: boolean;
  readonly photo?: string | undefined;
  /** Their contact record's own id, for an address; none for one who isn't a contact. */
  readonly contact?: string | undefined;
}

/** The mark before a name that is only its member's own word. */
export const OWN_WORD_MARK = "~";

export function memberFace(account: string, ownName: string | undefined, people: Pick<ChatPeople, "of">): MemberFace {
  const contact = people.of(account);
  if (contact !== undefined) return { account, name: contact.name, isOwnWord: false, photo: contact.photo, contact: contact.id };
  const own = ownName?.trim();
  return own ? { account, name: own, isOwnWord: true } : { account, name: undefined, isOwnWord: false };
}

/**
 * The name a member's disc draws its initials from: none for a name that is only their own word, so the disc shows the person symbol and nobody's
 * initials can be borrowed by giving oneself their name.
 */
export function discName(face: Pick<MemberFace, "name" | "isOwnWord">): string | undefined {
  return face.isOwnWord ? undefined : face.name;
}

/** A member in a sentence as a screen reader hears it: the mark said in words, where a row shows "~". */
export function memberShortSpoken(face: Pick<MemberFace, "name" | "isOwnWord">): string {
  const first = shortName(face.name);
  return face.isOwnWord ? t`${first} (as they call themselves)` : first;
}

/** A member's whole name as a row shows it: "Kim Ortega", "~Priya", or "Someone". */
export function memberName(face: Pick<MemberFace, "name" | "isOwnWord">): string {
  return face.isOwnWord ? `${OWN_WORD_MARK}${fullName(face.name)}` : fullName(face.name);
}

/** A member in a sentence and over their messages: the first word of their name, marked the same way. */
export function memberShort(face: Pick<MemberFace, "name" | "isOwnWord">): string {
  return face.isOwnWord ? `${OWN_WORD_MARK}${shortName(face.name)}` : shortName(face.name);
}

/** What a screen reader hears for a member: the mark said in words, since "~" is read as nothing or as a tilde. */
export function memberSpoken(face: Pick<MemberFace, "name" | "isOwnWord">): string {
  const name = fullName(face.name);
  return face.isOwnWord ? t`${name}, as they call themselves` : name;
}

/** The faces of a group's members, by account. */
export function membersOf(view: Pick<OpenGroupView, "members">, people: Pick<ChatPeople, "of">): ReadonlyMap<string, MemberFace> {
  return new Map(view.members.map((member) => [member.account, memberFace(member.account, member.ownName, people)]));
}

/** The face of someone who wrote in the group: a member now, or one who left, whose name the group no longer holds. */
export function faceOf(account: string, members: ReadonlyMap<string, MemberFace>, people: Pick<ChatPeople, "of">): MemberFace {
  return members.get(account) ?? memberFace(account, undefined, people);
}

/** Up to `most` members to draw on a group's plate: the person's contacts first, never the person. */
export function plateOf(view: Pick<OpenGroupView, "members">, people: Pick<ChatPeople, "of">, most = 3): readonly MemberFace[] {
  const others = view.members.filter((member) => !member.mine && !member.gone).map((member) => memberFace(member.account, member.ownName, people));
  return [...others.filter((face) => face.contact !== undefined), ...others.filter((face) => face.contact === undefined)].slice(0, most);
}

/** Up to `most` faces for a group's row, from who is in it by the log this phone holds: the person's contacts first, never the person. */
export function listedPlate(
  people: readonly { readonly account: string; readonly mine: boolean; readonly ownName?: string }[] | undefined,
  contacts: Pick<ChatPeople, "of">,
  most = 3,
): readonly MemberFace[] {
  const others = (people ?? []).filter((each) => !each.mine).map((each) => memberFace(each.account, each.ownName, contacts));
  return [...others.filter((face) => face.contact !== undefined), ...others.filter((face) => face.contact === undefined)].slice(0, most);
}

/** Whether the group shows as its invite: invited, and no join of the person's waits (once they joined, it says it is getting ready instead). */
export function showsAsInvite(view: Pick<OpenGroupView, "stand" | "steps">): boolean {
  return view.stand === "invited" && !view.steps.some((step) => step.kind === "join" && step.failed === undefined);
}

/** Whether the group has a page to open: for one the person is in, or was in and still reads. An invite has its own sheet. */
export function hasPage(view: Pick<OpenGroupView, "stand">): boolean {
  return view.stand === "member" || view.stand === "out";
}

/** Whether leaving asks for the next admin first: the only admin, someone to take it, and a group that isn't closed, which takes no admin (rule 46). */
export function asksNextAdmin(view: Pick<OpenGroupView, "admin" | "members" | "closed">): boolean {
  return mustNameNext(view) && !view.closed;
}

/** The member the app proposes as the next admin when the last one leaves: the one in the group longest, but the person (rule 47). */
export function proposedAdmin(members: readonly GroupMemberView[]): GroupMemberView | undefined {
  return members.filter((member) => !member.mine && !member.gone).toSorted((one, two) => one.since - two.since)[0];
}

/** Whether leaving asks the person to name the next admin: they are the only admin, and someone else is there to take it. */
export function mustNameNext(view: Pick<OpenGroupView, "admin" | "members">): boolean {
  if (!view.admin) return false;
  const others = view.members.filter((member) => !member.mine && !member.gone);
  return others.length > 0 && !others.some((member) => member.admin);
}

/** How many people are in a group: its members who aren't gone, the person among them. */
export function peopleCount(view: Pick<OpenGroupView, "members">): number {
  return view.members.filter((member) => !member.gone).length;
}

/** The most people in a group, members and open invites together, the person among them (rule 52). */
export const MOST_PEOPLE = 20;

/** Whether an admin may invite someone more now. */
export function hasRoom(view: Pick<OpenGroupView, "members" | "invited">): boolean {
  return view.members.length + view.invited.length < MOST_PEOPLE;
}

/** Whether the person may change who is in it and its name: an admin, in a group that is open and has its admins (rule 47). */
export function mayManage(view: Pick<OpenGroupView, "admin" | "noAdmin" | "closed" | "stand">): boolean {
  return view.admin && !view.noAdmin && !view.closed && view.stand === "member";
}

/** The longest name a group or a member's own name may be, in code points (rule 48). */
export const MOST_NAME = 64;

/** A name as a group takes it: trimmed, its spaces one each, one to 64 code points; undefined for one it doesn't take. */
export function nameTaken(name: string): string | undefined {
  const trimmed = name.trim().replace(/\s+/gu, " ");
  return trimmed === "" || [...trimmed].length > MOST_NAME ? undefined : trimmed;
}
