import { plural, t } from "@lingui/core/macro";
/**
 * The words of Settings › Privacy › Sharing (design §3, the people spec's rule 58): what the person shares and with whom, and Stop all sharing.
 * The confirm says what goes, in counts, and what stays; nobody is ever told. Plain and short; never an account id.
 */

export const SHARING_WORDS = {
  title: (): string => t`Sharing`,
  privacyLine: (): string => t`Your card, your contacts and Stop all sharing`,
  loading: (): string => t`Loading what you share`,
  yourCard: (): string => t`Your card`,
  cardLine: (): string => t`What your contacts see`,
  edit: (): string => t`Edit`,
  editName: (): string => t`Edit your card`,
  noCard: (): string => t`You haven’t made a card yet`,
  stop: (): string => t`Stop all sharing`,
  stopNote: (): string => t`Removes every contact and cancels your open invites. Nobody is told.`,
  stopHint: (): string => t`Asks before anything changes`,
  stopTitle: (): string => t`Stop all sharing?`,
  stopKeeps: (): string => t`Nobody is told. Your Mepedia pages stay. People can invite you again. They keep the card they last saw.`,
  // a contact's page says the same of one person (people-words.ts `keptLine`)
  stopReport: (): string => t`You can still report what your contacts sent you for up to 30 days.`,
  stopping: (): string => t`Stopping all sharing`,
  done: (): string => t`Sharing stopped. Nobody was told.`,
  waiting: (): string => t`Some of it will finish when your Sylo is back.`,
  unfinished: (): string => t`Some of it didn’t finish.`,
  again: (): string => t`Try again`,
  keep: (): string => t`Keep sharing`,
};

/** "all 12 contacts": two or more contacts a stop removes (one has messages of its own, so no language reads "all 1 contacts"). */
function contactsWords(count: number): string {
  return plural(count, { other: "all # contacts" });
}

/** "2 invites": the open invites a stop cancels. */
function invitesWords(count: number): string {
  return plural(count, { one: "# invite", other: "# invites" });
}

/**
 * The confirm's question, by what a stop takes: the contacts shown and the open invites. `invites` is undefined off a phone, which reads no
 * invites: the stop still cancels any there are, so the question says "your open invites". One contact is a message of its own in every
 * language, since some (Korean) have no singular form to choose.
 */
export function stopQuestion(contacts: number, invites: number | undefined): string {
  if (contacts === 0) {
    if (invites === undefined) return t`Cancel your open invites?`;
    if (invites === 0) return SHARING_WORDS.stopTitle();
    const what = invitesWords(invites);
    return t`Cancel ${what}?`;
  }
  if (contacts === 1) {
    if (invites === undefined) return t`Remove your contact and cancel your open invites?`;
    if (invites === 0) return t`Remove your contact?`;
    const what = invitesWords(invites);
    return t`Remove your contact and cancel ${what}?`;
  }
  const who = contactsWords(contacts);
  if (invites === undefined) return t`Remove ${who} and cancel your open invites?`;
  if (invites === 0) return t`Remove ${who}?`;
  const what = invitesWords(invites);
  return t`Remove ${who} and cancel ${what}?`;
}
