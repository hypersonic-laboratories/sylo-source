import { t } from "@lingui/core/macro";
import type { Label } from "@/core/people/link-records";
import type { Notice } from "@/core/people/people";
/**
 * The words of the People pages (Settings › People, a contact's page, My card): what each state says and what each refusal of the People object
 * (core/people/people.ts) reads as. Plain and short; never an account id, and never a word that says the other person left Sylo (rule 60).
 */
import type { SetUpProblem } from "@/core/people/set-up";
import { i18n } from "@/i18n";

export const PEOPLE_WORDS = {
  title: (): string => t`People`,
  loading: (): string => t`Loading your people`,
  myCard: (): string => t`My card`,
  makeCard: (): string => t`Make your card`,
  makeCardLine: (): string => t`Your name, for the people you invite`,
  yourCard: (): string => t`Your card`,
  invite: (): string => t`Invite someone`,
  inviteHint: (): string => t`Makes an invite link and opens the share sheet`,
  inviteNote: (): string => t`An invite works once and runs out in 7 days. Only share it with someone you know.`,
  emptyWeb: (): string => t`No one yet. Invite someone from the Sylo app on your phone.`,
  contacts: (): string => t`Contacts`,
  contactsNote: (): string => t`Labels are only for you. Nobody else sees them.`,
  someone: (): string => t`Someone`,
  newContacts: (): string => t`Just joined`,
  reviewLine: (): string => t`Is this who you invited? If not, they’re removed and can’t reach you.`,
  notThem: (): string => t`Not them`,
  notThemName: (name: string): string => t`Not them: ${name} isn’t who you invited`,
  ok: (): string => t`OK`,
  okName: (name: string): string => t`OK: ${name} is who you invited`,
  accepted: (name: string): string => t`${name} accepted`,
  saidNotThem: (name: string): string => t`${name} was removed and can’t reach you`,
  openInvites: (): string => t`Open invites`,
  cancel: (): string => t`Cancel`,
  readOnly: (): string => t`Accept invites on your phone. Here you can see who you’re connected to.`,
  desktop: (): string => t`Make invites on your phone. Here you can label, remove or block people.`,
  stopping: (): string => t`Stop all sharing is still finishing. It goes on the next time Sylo can reach your records.`,
  again: (): string => t`Try again`,
  offline: (): string => t`Can’t reach Sylo. Check your connection and try again.`,
  unavailable: (): string => t`Your people can’t be shown right now. Try again in a moment.`,
  notHere: (): string => t`People isn’t available on this device yet.`,
  failed: (): string => t`That didn’t go through. Try again in a moment.`,
  // a contact's page
  labelGroup: (): string => t`Label`,
  onlyYou: (): string => t`Only you see this`,
  birthday: (): string => t`Birthday`,
  checkReally: (name: string): string => t`Check it’s really ${name}`,
  checkLine: (name: string): string => t`Compare this code with ${name} in person or on a call. If it matches, you’re connected to the right person.`,
  checkChanges: (): string => t`It changes when either of you locks a device out.`,
  codeUnavailable: (): string => t`The code can’t be shown on this device.`,
  codeNotReady: (): string => t`The code isn’t ready yet. Check again in a little while.`,
  remove: (): string => t`Remove`,
  removeHint: (name: string): string => t`Removes ${name} from your contacts. They aren’t told.`,
  // each with its context: the same English is a block of text and a written report elsewhere, and one catalog's word would be read for both
  block: (): string => t({ message: "Block", context: "stop a person from reaching you" }),
  blockHint: (name: string): string => t`Blocks ${name}. They can’t reach you, and aren’t told.`,
  // as long as the Sylo keeps the records of closed cards (the people spec, rules 68 and 73). It says how long a report can be made, not when anything is
  // deleted: a card not opened yet goes at once, and the backend's copy goes only when Sylo is next open
  keptLine: (): string => t`You can still report what they sent you for up to 30 days.`,
  report: (): string => t({ message: "Report", context: "tell the reviewers about a person" }),
  reportHint: (name: string): string => t`Reports ${name} to the people who review reports`,
  removed: (name: string): string => t`${name} was removed`,
  blocked: (name: string): string => t`${name} was blocked`,
  moved: (name: string): string => t`Waiting for ${name}’s new keys.`,
  changed: (name: string): string => t`${name}’s keys don’t match. Remove them and connect again.`,
  goneBack: (): string => t`Back to People`,
  changesOnPhone: (): string => t`Change this on your phone or computer.`,
  // My card
  cardNote: (): string => t`Your contacts see this.`,
  name: (): string => t`Name`,
  addPhoto: (): string => t`Add a photo`,
  changePhoto: (): string => t`Change photo`,
  removePhoto: (): string => t`Remove photo`,
  photoNote: (): string => t`Your contacts see your photo. Someone you remove keeps the last one they saw.`,
  photoSaved: (): string => t`Photo saved. Your contacts get it.`,
  photoRemoved: (): string => t`Photo removed. Your contacts see your initials.`,
  hidePhoto: (): string => t`Hide photo`,
  showPhoto: (): string => t`Show photo`,
  hidePhotoHint: (name: string): string => t`Shows ${name}’s initials instead. They aren’t told.`,
  photoHidden: (): string => t`Photo hidden`,
  photoShown: (): string => t`Photo shown`,
  shareBirthday: (): string => t`Share my birthday`,
  birthdayFrom: (day: string): string => t`${day}, from your personal info`,
  noBirthday: (): string => t`Add your birthday in Personal info first.`,
  save: (): string => t`Save`,
  saveHint: (): string => t`Saves your card and sends it to your contacts`,
  saved: (): string => t`Saved. Your contacts get the new card.`,
  ownCode: (): string => t`Your safety code`,
  ownCodeLine: (): string => t`A contact can check it’s really you by comparing this code with the one they see.`,
  cardOnPhone: (): string => t`Change your card on your phone.`,
};

/** A label's own word. */
export function labelWord(label: Label): string {
  switch (label) {
    case "family":
      return t`Family`;
    case "trusted":
      return t`Trusted`;
    default:
      return t`Friends`;
  }
}

/** What a screen reader says for a label's chip: the label and that only the person sees it (whether it's the one set, the chip's state says). */
export function labelChipName(label: Label): string {
  const word = labelWord(label);
  return t`${word}, only you see this`;
}

const NO_DEVICE = (): string => t`This device isn’t ready for People yet. Try again in a moment.`;

/** What the person can do about a set-up that couldn't finish (core/people/set-up.ts). */
export function setUpWords(problem: Exclude<SetUpProblem, "offline" | "line_required">): string {
  switch (problem) {
    case "old_devices":
      return t`One of your devices has an older Sylo. Update it, or remove it in Settings, Devices.`;
    case "old_app":
      return t`Update Sylo on this phone first.`;
    case "other_phone":
      return t`Open Sylo on your other device to finish setting up.`;
    case "set_up_broken":
      return t`Sylo couldn’t finish setting up People on this account.`;
    default:
      return t`Confirm it’s you to finish setting up, then try again.`;
  }
}

/** Why an invite wasn't made, in words (core/people/invites.ts `InviteRefused`). */
export function inviteProblem(code: string): string {
  switch (code) {
    case "no_card":
      return t`Make your card first, so the person you invite knows it’s you.`;
    case "card_required":
    case "line_required":
      return t`Sylo is still setting up your card. Try again in a minute.`;
    case "old_devices":
    case "old_app":
    case "other_phone":
    case "not_confirmed":
    case "set_up_broken":
      return setUpWords(code);
    case "stopping":
      return t`Stop all sharing is still finishing. Try again once it’s done.`;
    case "too_many_invites":
      return t`You have a lot of open invites. Cancel one first.`;
    case "rate_limited":
      return t`You’ve made a lot of invites today. Try again tomorrow.`;
    case "restricted":
      return t`You can’t make invites right now.`;
    case "terms_required":
      return t`Agree to the updated Terms first. Open Sylo again to see them.`;
    case "too_many_contacts":
      return t`You’re connected to as many people as Sylo allows.`;
    case "use_phone":
      return t`Make invites on your phone.`;
    case "no_device":
      return NO_DEVICE();
    case "no_link_host":
      return t`This version of Sylo can’t make invites.`;
    case "network":
      return PEOPLE_WORDS.offline();
    default:
      return PEOPLE_WORDS.failed();
  }
}

/** Why a change to a contact or an invite didn't go through. */
export function changeProblem(code: string): string {
  switch (code) {
    case "read_only":
    case "use_phone":
      return PEOPLE_WORDS.changesOnPhone();
    case "network":
      return PEOPLE_WORDS.offline();
    case "too_late":
      return t`It’s too late for Not them now. Open them to remove or block them.`;
    case "no_device":
      return NO_DEVICE();
    case "not_found":
      return t`They’re not in your contacts any more.`;
    case "version_conflict":
      return t`Another of your devices changed this just now. Try again.`;
    default:
      return PEOPLE_WORDS.failed();
  }
}

/** Why the person's photo couldn't be saved or taken away. */
export function photoProblem(code: string): string {
  switch (code) {
    case "unreadable_photo":
      return t`That picture can’t be used. Choose another.`;
    case "old_app":
      return setUpWords(code);
    default:
      return changeProblem(code);
  }
}

/** Why the card couldn't be saved, or what its name needs. */
export function cardProblem(code: string): string {
  switch (code) {
    case "empty":
      return t`Add your name.`;
    case "too_long":
      return t`That name is too long.`;
    case "not_shown":
      return t`Use a name people can read.`;
    case "edge_space":
      return t`Take out the space at the start or end.`;
    case "use_phone":
      return PEOPLE_WORDS.cardOnPhone();
    case "invalid_card":
      return t`Your card can’t be saved like this. Check the name.`;
    case "no_device":
      return NO_DEVICE();
    case "version_conflict":
      return t`Another of your devices changed this just now. Try again.`;
    case "network":
      return PEOPLE_WORDS.offline();
    default:
      return PEOPLE_WORDS.failed();
  }
}

/** What the People page tells the person once (core/people/removal.ts `Notice`). */
export function noticeWords(notice: Notice): string {
  const name = notice.name !== undefined && notice.name.length > 0 ? notice.name : undefined;
  switch (notice.kind) {
    case "unchecked":
      return t`Someone used one of your invites, but it couldn’t be checked, so it was cancelled.`;
    case "no_longer_valid":
      return name === undefined ? t`An invite you joined is no longer valid.` : t`The invite from ${name} is no longer valid.`;
    default:
      return name === undefined ? t`You’re not connected to someone any more.` : t`You’re not connected to ${name} any more.`;
  }
}

/** When an open invite runs out, as a day. */
export function runsOut(expires: number): string {
  const day = i18n.date(new Date(expires), { month: "short", day: "numeric" });
  return t`Runs out ${day}`;
}

/** When an open invite was made, as a day. */
export function madeOn(made: number): string {
  const day = i18n.date(new Date(made), { month: "short", day: "numeric" });
  return t`Made ${day}`;
}

/** An open invite as one line: made and runs out. */
export function inviteLine(invite: { readonly made: number; readonly expires: number }): string {
  return `${madeOn(invite.made)} · ${runsOut(invite.expires)}`;
}

/** What Cancel on an open invite is called by a screen reader. */
export function cancelInviteName(invite: { readonly made: number }): string {
  const day = i18n.date(new Date(invite.made), { month: "short", day: "numeric" });
  return t`Cancel the invite made ${day}`;
}

/** The safety code as the eye reads it: six groups of five in two lines of three. */
export function codeLines(text: string): readonly string[] {
  const groups = text.split(/\s+/u).filter((each) => each.length > 0);
  return groups.length === 6 ? [groups.slice(0, 3).join(" "), groups.slice(3).join(" ")] : [groups.join(" ")];
}
