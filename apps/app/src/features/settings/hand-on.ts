/**
 * Before an account is deleted, its groups are handed on (the chats spec, rule 47): every group where the person is the only admin gets the member in it
 * longest as its admin, signed, so nobody is left in a group nobody looks after. A group that can't be reached is named to the person, who may delete all
 * the same: nothing in a group holds up a deletion. Pure but for the call itself: tested without a screen.
 */
import { t } from "@lingui/core/macro";

import type { Chats, Groups } from "@/core/chats/face";
import { groupName, listed } from "@/features/people-chats/group-words";

/** The names of the groups that couldn't be handed on; none where there was nothing to hand on, or no groups. A hand-on that failed whole names "your groups". */
export async function handOnGroups(groups: Pick<Groups, "handOn" | "view"> | undefined): Promise<readonly string[]> {
  if (groups === undefined) return [];
  const outcome = await groups.handOn().catch(() => undefined);
  if (outcome === undefined) return [t`your groups`];
  // two groups with no name yet are named once
  return [...new Set(outcome.unreached.map((chat) => groupName(groups.view.groups.find((each) => each.chat === chat)?.name)))];
}

/**
 * The groups this device hands on before a deletion: none in a browser, which makes no admin entry (the chats spec, rules 47 and 55.4), so it tries nothing
 * and names nothing; a phone's, and the desktop app's where it has chats.
 */
export function groupsToHandOn(chats: Pick<Chats, "isBrowser" | "groups"> | undefined): Groups | undefined {
  return chats?.isBrowser === true ? undefined : chats?.groups;
}

/** Whether the deletion says that the phone hands the groups on: on the web wherever nothing here does (no chats, or a browser's). */
export function saysPhoneHandsOn(chats: Pick<Chats, "isBrowser" | "groups"> | undefined, isWeb: boolean): boolean {
  return isWeb && groupsToHandOn(chats) === undefined;
}

/** Said where this device has no groups to hand on (the web, a browser's chats): they would be left with no admin, and the phone hands them on. */
export const handOnFromPhoneWords = (): string =>
  t`Groups where you’re the only admin will be left without one. To hand them on first, delete your account from your phone.`;

/** Said while the groups are handed on. */
export const handingWords = (): string => t`Handing on your groups`;

/** Said over the hold when some couldn't be: those groups may be left with no admin, and a second hold deletes all the same. */
export function unreachedWords(names: readonly string[]): string {
  const list = listed(names);
  return t`Sylo couldn’t reach ${list} to name a new admin. Hold again to delete your account anyway.`;
}
