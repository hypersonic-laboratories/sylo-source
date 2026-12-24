import { t } from "@lingui/core/macro";
/**
 * The words of an invite: the one the person sends ("Invite someone") and the one they open (`/i`). Each state of the People object's look and
 * join (core/people/redeem.ts) reads as one plain line; a name is said only once every check passed (rule 50), so the lines for a link that
 * couldn't be checked never name anyone.
 */
import type { InviteLinkError } from "@sylo/protocol/invite-link";
import { PEOPLE_WORDS, setUpWords } from "./people-words";

export const INVITE_WORDS = {
  /** The line the share sheet carries with the link. */
  shareLine: (): string => t`Join me on Sylo`,
  cardFirstTitle: (): string => t`Make your card first`,
  cardFirstLine: (): string => t`The person you invite sees your name before they join, so they know it’s you.`,
  makeCard: (): string => t`Make your card`,
  notNow: (): string => t`Not now`,
  reading: (): string => t`Checking the invite`,
  invited: (name: string): string => t`${name} invited you`,
  onlyIfYouKnow: (name: string): string => t`Only join if you know ${name}.`,
  join: (): string => t`Join`,
  joinHint: (name: string): string => t`Connects you and ${name} on Sylo`,
  joining: (): string => t`Joining`,
  /** What a screen reader says once a join went through. */
  joined: (name: string): string => t`You and ${name} are connected`,
  connected: (): string => t`You’re connected`,
  connectedLine: (name: string): string => t`You and ${name} can now see each other’s cards.`,
  already: (name: string): string => t`You’re already connected to ${name}`,
  alreadyLine: (): string => t`Nothing more to do. You can open their page to see their card.`,
  openPage: (): string => t`Open their page`,
  done: (): string => t`Done`,
  know: (name: string): string => t`How do you know ${name}?`,
  familyGroup: (name: string): string => t`How you know ${name}`,
  skip: (): string => t`Skip`,
  tryAgain: (): string => PEOPLE_WORDS.again(),
  pasteTitle: (): string => t`Open an invite`,
  pasteLine: (): string => t`Paste an invite link someone sent you.`,
  pasteField: (): string => t`Invite link`,
  paste: (): string => t`Paste an invite link`,
  nothingToPaste: (): string => t`Nothing to paste. Copy the invite link first.`,
  openLink: (): string => t`Open an invite link`,
  openLinkHint: (): string => t`Paste a link someone sent you`,
  ownTitle: (): string => t`This is your invite`,
  problemTitle: (): string => t`This invite can’t be opened`,
  phoneTitle: (): string => t`Open this on your phone`,
  waitTitle: (): string => t`Not right now`,
};

/** Why a link isn't one to look at (rule 23), in the person's words. */
export function linkErrorWords(code: InviteLinkError): string {
  switch (code) {
    case "groups_not_yet":
      return t`That’s a group invite. Groups are coming.`;
    case "not_an_invite_link":
      return t`That isn’t an invite link for this app.`;
    case "invite_too_old":
      return t`This link is from an older Sylo. Ask for a new link.`;
    case "unknown_invite_version":
      return t`This invite needs a newer Sylo. Update the app, then open the link again.`;
    default:
      return t`Part of this link is missing or changed. Ask for a new one.`;
  }
}

/** The look's and the join's other states (core/people/redeem.ts `LinkLook`, `Joined`); `name` only where every check passed. */
export function lookWords(state: string, name?: string): string {
  switch (state) {
    case "use_phone":
      return t`Invites are accepted in the Sylo app on your phone. Open this link there.`;
    case "own_invite":
      return t`This is your own invite. Send it to someone you know.`;
    case "no_longer_valid":
      return t`This invite is no longer valid. Ask for a new link.`;
    case "unchecked":
      return name === undefined
        ? t`This invite couldn’t be checked. Ask the person who sent it for a new link.`
        : t`This invite couldn’t be checked. Ask ${name} for a new link.`;
    case "try_later":
      return t`Sylo couldn’t finish checking this invite. Try again in a few minutes.`;
    case "offline":
      return PEOPLE_WORDS.offline();
    case "signed_out":
      return t`Sign in to Sylo first, then open the link again.`;
    case "no_device":
      return t`This phone isn’t ready for invites yet. Try again in a moment.`;
    case "restricted":
      return t`You can’t accept invites right now.`;
    case "terms_required":
      return t`Agree to the updated Terms to join.`;
    case "terms_failed":
      return t`Your agreement to the Terms couldn’t be saved. Try again.`;
    case "too_many_contacts":
      return t`You’re connected to as many people as Sylo allows.`;
    case "rate_limited":
      return t`You’ve opened a lot of invites today. Try again tomorrow.`;
    case "line_required":
      return t`Sylo is still setting up your account. Try again in a minute.`;
    case "old_devices":
    case "old_app":
    case "other_phone":
    case "not_confirmed":
    case "set_up_broken":
      return setUpWords(state);
    case "stopping":
      return t`Stop all sharing is still finishing. Try again once it’s done.`;
    case "no_card":
      return name === undefined ? t`Make your card first, so they know it’s you.` : t`Make your card first, so ${name} knows it’s you.`;
    default:
      return PEOPLE_WORDS.failed();
  }
}

/** Whether a state can pass if tried again soon (Try again), rather than needing something else first: an update, another device, or nothing at all. */
export function triesAgain(state: string): boolean {
  return (
    state === "try_later" ||
    state === "offline" ||
    state === "no_device" ||
    state === "line_required" ||
    state === "old_devices" ||
    state === "not_confirmed" ||
    state === "stopping" ||
    state === "terms_failed" ||
    state === "terms_required"
  );
}
