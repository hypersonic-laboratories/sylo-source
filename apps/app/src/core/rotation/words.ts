// What "Remove and lock out" says, written on this device: what it costs before the person agrees, who confirms it, each way it can fail
// as a plain sentence, why a device can't do it and what to do instead, and what a device it signed out tells the person. Never from text
// a server sent.
import { plural, t } from "@lingui/core/macro";
import { cantChangeTrustedLine, lineTroubleLine, lockOutStrandedLine } from "../people/line-words.ts";
import { LINE_TROUBLE, USE_PHONE } from "../people/own-line.ts";
import type { WordsProblem } from "../recovery/words.ts";
import type { HomeNamed, HomeSystem, LockOutBlock, LockOutStanding } from "./standing.ts";

/** What the presence check says as the person locks their other devices out. Fixed words: the screen asking first says what it does. */
export const lockOutPrompt = (): string => t`Confirm it's you to lock out your other devices`;

/** What the presence check says as the person's recovery words are put on record. */
export const commitPrompt = (): string => t`Confirm it's you to save your recovery words`;

export const LOCK_OUT_WORDS = Object.freeze({
  get action(): string {
    return t`Remove and lock out`;
  },
  get actionHint(): string {
    return t`Explains what it does first, then asks you to confirm it's you.`;
  },
  get askTitle(): string {
    return t`Lock out every other device?`;
  },
  get askLede(): string {
    return t`Your account gets new keys right away. Use this when a device is lost or stolen.`;
  },
  /** The cost, said before the person agrees: one short line each. */
  get costs(): readonly string[] {
    return [
      t`This device stays signed in.`,
      t`Every other phone, computer and browser is signed out and has to be paired again.`,
      t`Your routines need your OK again.`,
      t`Computers and browsers you linked have to be linked again.`,
      t`It can't be undone.`,
    ];
  },
  get next(): string {
    return t`Continue`;
  },
  get cancel(): string {
    return t`Cancel`;
  },
  get confirmTitle(): string {
    return t`Confirm it's you`;
  },
  get wordsLede(): string {
    return t`Type your recovery words to confirm it's you.`;
  },
  get biometricLede(): string {
    return t`Type your recovery words, then confirm with Face ID or your fingerprint.`;
  },
  get newWordsLede(): string {
    return t`You'll confirm with Face ID or your fingerprint.`;
  },
  get wordsLabel(): string {
    return t`Recovery words`;
  },
  get noWords(): string {
    return t`I don't have my recovery words`;
  },
  get noWordsNote(): string {
    return t`Sylo will make new recovery words and show them once this is done. Your old words stop working.`;
  },
  get haveWords(): string {
    return t`Type my recovery words instead`;
  },
  get working(): string {
    return t`Locking out your other devices…`;
  },
  get doneTitle(): string {
    return t`Your other devices are locked out`;
  },
  get doneBody(): string {
    return t`Only this device is on your account now. Pair your other devices again from Devices, with Add a device.`;
  },
  get pendingBody(): string {
    return t`Your account has its new keys. Sylo's servers are still catching up, so this device keeps trying.`;
  },
  get unfinishedBody(): string {
    return t`Your account has its new keys, but your Sylo couldn't take the change yet. Open Devices again later.`;
  },
  get newWordsTitle(): string {
    return t`Your new recovery words`;
  },
  get newWordsNote(): string {
    return t`Write them down and keep them somewhere safe. They're shown only this once, and your old words no longer work.`;
  },
  get done(): string {
    return t`Done`;
  },
  get retry(): string {
    return t`Try again`;
  },
});

/**
 * What the confirm step says first, for the way `standing` signs: on a Mac that hosts the person's Sylo, Touch ID; on a PC, the recovery
 * words alone; on a phone, Face ID or a fingerprint. `typed`: the recovery words are typed here.
 */
export function lockOutLede(standing: Extract<LockOutStanding, { readonly can: true }>, typed: boolean): string {
  if (standing.way === "words") {
    return standing.on === "windows"
      ? t`Type your recovery words to confirm it's you. On a PC, only your recovery words can do this.`
      : LOCK_OUT_WORDS.wordsLede;
  }
  if (standing.on === "mac") {
    return typed ? t`Type your recovery words, then confirm with Touch ID.` : t`You'll confirm with Touch ID.`;
  }
  return typed ? LOCK_OUT_WORDS.biometricLede : LOCK_OUT_WORDS.newWordsLede;
}

/**
 * Why a lock-out didn't go, as a sentence. `kept`: a signed change is still on this device and goes again without a new check. `on`: this
 * device is the Mac or PC that hosts the person's Sylo, whose check is Touch ID, never Face ID or a fingerprint.
 */
export function lockOutLine(code: string, kept = false, on?: HomeSystem): string {
  switch (code) {
    case "cancelled":
      return on === "mac" ? t`Nothing was changed. This needs Touch ID.` : t`Nothing was changed. This needs Face ID or your fingerprint.`;
    case "invalidated":
      return on === "mac"
        ? t`Your Touch ID fingerprints changed since this Mac was set up, so it can't confirm this with them. Use your recovery words.`
        : t`Your Face ID or fingerprints changed since this device was set up, so it can't confirm this with them. Use your recovery words.`;
    case "rotation_unread":
    case "rotation_foreign":
      return t`This device holds a key from an earlier lock-out that it can't use, so it can't lock out other devices or erase its keys. Lock out from another of your devices, or with your recovery words on a new one.`;
    case "rotation_kept":
      return t`This device started locking out the other devices and hasn't finished. Its keys stay until that's done, so your account isn't left without them. Try again once you're online.`;
    case "unauthenticated":
    case "session_expired":
      return t`This device isn't signed in any more. Sign out, sign in again, then try again.`;
    case "unavailable":
    case "failed":
      return on === "mac"
        ? t`Touch ID didn't work here, so nothing was changed. Try again.`
        : t`Face ID or your fingerprint didn't work here, so nothing was changed. Try again.`;
    case "chain_held":
      return t`Your account is busy with another change. Wait a few minutes and try again.`;
    case "statement_missing":
      return t`This device isn't trusted to do this for your account, so nothing was changed. Try with your recovery words.`;
    case "wrap_mismatch":
      return t`Your account's recovery words changed while you were doing this, so nothing was changed. Try again.`;
    case "bundle_fork":
      return t`Your Sylo holds a different history of your account, so this couldn't finish. Try again later.`;
    case "network":
      return kept
        ? t`Can't reach Sylo right now. Nothing is lost: try again once you're back online.`
        : t`Can't reach Sylo right now, so nothing was changed. Check your connection and try again.`;
    case "words_mismatch":
      return t`Those aren't this account's recovery words. Check them and try again.`;
    case "words_needed":
      return t`Type your recovery words to go on.`;
    case "head_conflict":
      return t`Your account changed while you were doing this. Try again.`;
    case "locked_out":
      return t`Another of your devices just did this, so this device was signed out.`;
    case "home_elsewhere":
    case "no_signer":
    case "keys_moving":
      return lockOutBlockLine(code, on === undefined ? {} : { on });
    // a computer signs no handoff (crypto objects spec, rule 357): said as the lock-out's own block is
    case USE_PHONE:
      return lockOutBlockLine("desktop");
    // a rotation this device keeps, made before the account had its record: only another head in its place frees it
    case "line_missing":
      return kept ? lockOutStrandedLine() : cantChangeTrustedLine();
    default:
      // a served line the crypto core refused: the one thing, with no connection, that stops a lock-out before it signs
      return LINE_TROUBLE.has(code) ? lineTroubleLine() : t`Something went wrong, so nothing was changed. Try again.`;
  }
}

/** What is wrong with the recovery words as typed, in the words the join screen uses for the same mistakes: never the words but the one typed wrong. */
export function wordsProblemLine(problem: WordsProblem): string {
  if (problem.kind === "count") {
    return plural(problem.count, { one: "You've entered # word. Your recovery words are 24.", other: "You've entered # words. Your recovery words are 24." });
  }
  const { index: position, word } = problem;
  return t`Word ${position}, “${word}”, isn't one of the recovery words. Check its spelling.`;
}

/** How long a held account asks to wait, said after its sentence where the answer carried it. */
export function waitLine(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return plural(minutes, { one: "Try again in about # minute.", other: "Try again in about # minutes." });
}

/**
 * Why "Remove and lock out" can't be done from this device, and what to do instead. `home`: the way through the computer that hosts the
 * person's Sylo is offered, and that computer's name where it is known; `on`: this device is that computer.
 */
export function lockOutBlockLine(why: LockOutBlock, about: { readonly on?: HomeSystem; readonly home?: HomeNamed } = {}): string {
  const computer = about.home?.name;
  switch (why) {
    case "web":
      return t`To remove a device and lock it out, use the Sylo app on your phone. A browser can't do it.`;
    case "desktop":
      return t`To remove a device and lock it out, use the Sylo app on your phone.`;
    case "desktop_home":
      if (about.home === undefined) {
        return t`Your Sylo lives on a computer. To remove a device and lock it out, move your Sylo back to Sylo's cloud first, then use the Sylo app on your phone.`;
      }
      return computer === undefined
        ? t`Your Sylo lives on another computer. To lock a device out, open Sylo on that computer and do it there. If you can't get to it, move your Sylo back to Sylo's cloud first, then use the Sylo app on your phone.`
        : t`Your Sylo lives on ${computer}. To lock a device out, open Sylo on that computer and do it there. If you can't get to it, move your Sylo back to Sylo's cloud first, then use the Sylo app on your phone.`;
    case "home_elsewhere":
      if (about.home === undefined) {
        return t`Your Sylo lives on your computer. To lock a device out, move your Sylo back to Sylo's cloud first, then do it from this phone.`;
      }
      return computer === undefined
        ? t`Your Sylo lives on your computer. To lock a device out, open Sylo on that computer and do it there. If you can't get to it, move your Sylo back to Sylo's cloud first, then do it from this phone.`
        : t`Your Sylo lives on ${computer}. To lock a device out, open Sylo on that computer and do it there. If you can't get to it, move your Sylo back to Sylo's cloud first, then do it from this phone.`;
    case "no_signer":
      if (about.on === "mac") {
        return t`This account can't lock a device out: it has no recovery words on record, and this Mac has no Touch ID key your account trusts. Remove still signs a device out.`;
      }
      if (about.on === "windows") {
        return t`This account can't lock a device out from this PC: it has no recovery words on record. Remove still signs a device out.`;
      }
      return t`This account can't lock a device out: it has no recovery words on record, and this device has no Face ID or fingerprint key your account trusts. Remove still signs a device out.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "unavailable":
      return t`This device can't lock a device out right now.`;
    // a build that doesn't offer it says nothing of it
    case "off":
      return "";
  }
}

/** What a device says once "Remove and lock out" on another device signed it out, and the one thing it offers. */
export const SIGNED_OUT_WORDS = Object.freeze({
  get title(): string {
    return t`This device was signed out`;
  },
  get body(): string {
    return t`“Remove and lock out” was used on another of your devices, so this one can't open your account any more. Nothing of your account is kept here.`;
  },
  get pair(): string {
    return t`To use Sylo here again, pair this device from one that's still on your account.`;
  },
  get stolen(): string {
    return t`If that was done because this device was lost or stolen, there's nothing more to do.`;
  },
  get action(): string {
    return t`Pair this device again`;
  },
  get actionHint(): string {
    return t`Opens sign-in, where this device can be added to your account again.`;
  },
  get erasing(): string {
    return t`Erasing this device's keys…`;
  },
});

/** What the device list says on the device a rotation kept, until the person puts it away. */
export const AFTER_WORDS = Object.freeze({
  get title(): string {
    return t`After Remove and lock out`;
  },
  routines: (count: number): string => plural(count, { one: "# routine needs your OK again.", other: "# routines need your OK again." }),
  get approve(): string {
    return t`Approve again`;
  },
  get approving(): string {
    return t`Asking…`;
  },
  get approveHint(): string {
    return t`Asks you to confirm each routine, as when you first set it up.`;
  },
  get devices(): string {
    return t`Your other devices were signed out. Pair each one again with Add a device.`;
  },
  get links(): string {
    return t`Computers and browsers you linked to Sylo need linking again.`;
  },
  get dismiss(): string {
    return t`Got it`;
  },
  get wordsTitle(): string {
    return t`Your new recovery words`;
  },
  get wordsNote(): string {
    return t`Write them down and keep them somewhere safe. Your old words no longer work.`;
  },
  get wordsSeen(): string {
    return t`I've saved them`;
  },
  get wordsLost(): string {
    return t`Your recovery words were replaced, and Sylo closed before it could show you the new ones. Make new recovery words now.`;
  },
  get wordsRemake(): string {
    return t`Make new recovery words`;
  },
});

/** What a phone another device removed offers before anything is erased (crypto objects spec, rules 331 and 343). */
export const REMOVED_LOCK_WORDS = Object.freeze({
  get lede(): string {
    return t`If that wasn't you, lock the other devices out from here. This device comes back onto your account and every other one is signed out.`;
  },
  get action(): string {
    return t`Lock out the other devices`;
  },
});

/** Why this device shows no new recovery words, and where they are made instead (core/recovery). */
export const wordsElsewhereLine = (): string =>
  t`Your recovery words are on record. To replace them, open Recovery words in the Sylo app on a phone that's on your account.`;

/** The one-time step that puts the account's recovery words on record (crypto objects spec, rule 343, "Keeping a signer"). */
export const COMMIT_WORDS = Object.freeze({
  get title(): string {
    return t`Save your recovery words`;
  },
  get body(): string {
    return t`Recovery words get you back into your account, and let you lock out a device that's lost or stolen. Saving them takes a minute.`;
  },
  get action(): string {
    return t`Save recovery words`;
  },
  get later(): string {
    return t`Not now`;
  },
  get noLater(): string {
    return t`This has waited as long as it can. Save your recovery words to go on.`;
  },
});
