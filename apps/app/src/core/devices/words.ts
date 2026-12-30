// What the device list says, written on this device from what it holds: a device's or a login's name when its record gives none, where our
// servers saw it join, the presence check's words for a removal, each way a removal or an ending can fail as a plain sentence, the notice
// every device shows after a device is added or a browser logs in (backend API spec, rule 139), and what a removed device tells the person.
// Never from text a server sent: a label is the device's own word, shown as such.
import { t } from "@lingui/core/macro";
import { countryName } from "../pairing/words.ts";
import { cantChangeTrustedLine, lineTroubleLine, removeFromPhoneLine, unconfirmedLine } from "../people/line-words.ts";
import { LINE_TROUBLE, USE_PHONE } from "../people/own-line.ts";
import type { RecordPlace } from "./records.ts";

/** What a device registers as (backend API spec, rule 24). */
export type DevicePlatformName = "ios" | "android" | "windows" | "macos" | "linux" | "web" | "terminal";

/** A full device's name when its record gives none: what its registration says it runs on, or `A device`. */
export function deviceName(platform: DevicePlatformName | undefined): string {
  switch (platform) {
    case "ios":
      return t`An iPhone or iPad`;
    case "android":
      return t`An Android device`;
    case "windows":
      return t`A Windows computer`;
    case "macos":
      return t`A Mac`;
    case "linux":
      return t`A Linux computer`;
    case "web":
      return t`A browser device`;
    case "terminal":
      return t`A terminal`;
    case undefined:
      return t`A device`;
  }
}

/** A web login's name when its record gives none. */
export const loginName = (): string => t`A browser`;

/** The English of `loginName`, for sample data that is not shown to a person. */
export const LOGIN_NAME = "A browser";

/** A person's Chrome by the computer they named when they linked it: the one name it has in Devices and in Computers. */
export function chromeName(label: string | undefined): string {
  return label === undefined || label.trim() === "" ? t`Your Chrome` : t`Chrome on ${label}`;
}

/** The Chrome extension's link by the computer named when it was linked: the one name it has in Devices ("Chrome extension on Bison"). */
export function extensionName(label: string | undefined): string {
  return label === undefined || label.trim() === "" ? t`Chrome extension` : t`Chrome extension on ${label}`;
}

/** Sylo signed in on the web, by the browser's own label ("Chrome on Mac"): one short line, under the heading that says it is Sylo on the web. */
export function webLoginName(label: string | undefined): string {
  return label === undefined || label.trim() === "" ? t`A browser` : label;
}

/** Where our servers saw it join, by its city, region and country as its token gave them, or undefined when that isn't known. */
export function placeWords(place: RecordPlace | undefined): string | undefined {
  if (place === undefined || place.country === "XX" || place.country === "T1") {
    return undefined;
  }
  return [place.city, place.region, countryName(place.country)].filter((part): part is string => part !== undefined && part !== "").join(", ");
}

/**
 * What the presence check says as the person removes a device. Fixed words: a device's label is its own word, and the system's sheet shows
 * only what this device writes; the screen asking first names the device.
 */
export const removalPrompt = (): string => t`Confirm it's you to remove a device from your account`;

/** Why a removal didn't go, or how it went (not done yet, or done but the device keeps its keys), as a sentence. */
export function removalLine(code: string): string {
  switch (code) {
    case "cancelled":
      return t`Removing a device needs Face ID, your fingerprint or your passcode. Try again.`;
    case "unavailable":
      return t`Set up Face ID, a fingerprint or a passcode on this device to remove another one.`;
    case "keys_moving":
      return t`This device is still setting up its keys. Try again in a moment.`;
    case "this_device":
      return t`To stop using this device, sign out here instead.`;
    case "not_listed":
      return t`That device isn't on your account any more.`;
    case "head_conflict":
      return t`Your account changed while you were removing it. Try again.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "pending":
      return t`Removed here. Sylo's servers haven't confirmed it yet, so this device keeps trying.`;
    // a removed phone or computer keeps the account's root key, which this version can't change (crypto objects spec, "Removing a device is
    // not revocation"; KEY-12): said after every removal of one, so nobody counts a lost device as cut off
    case "keeps_keys":
      return t`Removed. It still has your account's keys, so if it's lost or stolen, removing it doesn't lock it out yet.`;
    case "unfinished":
      return t`This removal couldn't finish. Try again from your device list.`;
    case "unavailable_here":
      return t`This device can't remove devices right now.`;
    // a computer or a browser signs no line statement (crypto objects spec, rule 357): nothing was signed or sent
    case USE_PHONE:
      return removeFromPhoneLine();
    // this build made a head its account's line would have to state, and can't make the statement: nothing was kept or sent on
    case "line_missing":
      return cantChangeTrustedLine();
    // signed, sent, and not answered: nothing is removed until the servers say so
    case "unconfirmed":
      return unconfirmedLine();
    default:
      // a served line this device didn't take, for a removal that needed it
      return LINE_TROUBLE.has(code) ? lineTroubleLine() : t`Something went wrong, so nothing was removed. Try again.`;
  }
}

/** Why the list couldn't be read, as a sentence: what it shows is what this device read last. */
export function readLine(code: string): string {
  switch (code) {
    case "network":
      return t`Can't reach Sylo right now. This list is what this device saw last.`;
    // your Sylo lives on the person's computer, which keeps the names: the list is whole, its names as last read or by type until it answers
    case "home_waiting":
      return t`Names show once your Sylo answers from your computer.`;
    case "home_away":
      return t`Your computer is away, so names show once it's back.`;
    default:
      return t`This list couldn't be read just now. It's what this device saw last.`;
  }
}

/** Why ending a web login didn't go, or that it is still being confirmed, as a sentence. */
export function endLine(code: string): string {
  switch (code) {
    case "kept":
      return t`Sent. Your Sylo hasn't confirmed it yet, so this device keeps sending it.`;
    case "unavailable_here":
      return t`This device can't end web logins right now.`;
    default:
      return t`Something went wrong, so that login wasn't ended. Try again.`;
  }
}

/** Rename's words, written here: the rules a name follows, and why a rename didn't go. */
export const RENAME_WORDS = Object.freeze({
  get action(): string {
    return t`Rename`;
  },
  get name(): string {
    return t`Name`;
  },
  get save(): string {
    return t`Save`;
  },
  get saving(): string {
    return t`Saving…`;
  },
  get cancel(): string {
    return t`Cancel`;
  },
  get rule(): string {
    return t`Use 1 to 64 characters, with no line breaks.`;
  },
  // A Chrome is always shown as "Chrome on <name>", so the name asked for is the computer's, not "Chrome"
  get chromeHint(): string {
    return t`The computer's name, 1 to 64 characters. It shows as “Chrome on” and this name.`;
  },
});

/** Why a rename didn't go, as a sentence. */
export function renameLine(code: string): string {
  switch (code) {
    case "invalid":
      return RENAME_WORDS.rule;
    case "version_conflict":
      return t`Another of your devices changed this name at the same time. Try again.`;
    case "not_listed":
      return t`That isn't on your account any more.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "unavailable_here":
      return t`This device can't rename right now.`;
    default:
      return t`Something went wrong, so the name wasn't changed. Try again.`;
  }
}

/** What a device another of the person's devices removed says, and the one thing it offers. */
export const REMOVED_WORDS = Object.freeze({
  get title(): string {
    return t`This device was removed`;
  },
  get body(): string {
    return t`Another of your devices removed this one from your account, so it can't reach your Sylo any more. If that wasn't you, check your devices on another one, and keep your recovery words safe.`;
  },
  get erase(): string {
    return t`Erase this device's keys`;
  },
  get erased(): string {
    return t`This device's keys are erased. To use Sylo here again, add it from another of your devices.`;
  },
});

/**
 * Taking a browser's chats back, on Devices (the chats spec, rule 55, item 1): what the offer says first, since it isn't a removal. The browser stays on the
 * account with its passes and every talk secret it opened, so it can still fetch and open whatever was sealed before each chat's next key set, loaded or
 * not; only removing it ends what it can reach.
 */
export function takeChatsBackWords(): { readonly action: string; readonly title: string; readonly body: string; readonly confirm: string } {
  return {
    action: t`Take back chats`,
    title: t`Take back chats from this browser?`,
    body: t`It stays on your account, and it can still open the messages sent before this, even ones it hasn't loaded yet. It can't read what's sent once each chat moves to new keys. To cut it off completely, remove it.`,
    confirm: t`Take chats back`,
  };
}

/**
 * Why taking a browser's chats back didn't finish, as a plain sentence. `isWrittenOff`: its record says no already, so Devices offers it no more, and what is
 * left (the card's turn, noted before the record was written) the phone's next look does by itself.
 */
export function takeChatsBackLine(code: string, isWrittenOff: boolean): string {
  if (isWrittenOff) {
    return t`Sylo will finish this shortly. To cut it off now, remove this browser.`;
  }
  return code === "network"
    ? t`Can't reach Sylo right now. Check your connection and try again.`
    : t`Taking chats back didn't finish. Try again, or remove this browser to cut it off.`;
}
