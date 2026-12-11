/**
 * What a connector's permissions panel says (Settings → Connectors → an account's Permissions): for each account of the connector, each class
 * of action its connector offers, on or off, in the words of what that connector does, and how a change ended. The screen
 * (./ConnectorPermissionsScreen) draws this; nothing here reaches a network.
 *
 *   Gmail
 *   ana@example.com
 *     Read your mail                    [on]
 *     Write drafts                      [on]
 *     Send email                        [off]   each one asks you first, unless pre-approved below
 *   Turning one off takes effect now. Turning one on asks for Face ID, your fingerprint or your passcode.
 */
import { t } from "@lingui/core/macro";
import { classTitle } from "@sylo/connectors/permissions";
import { connectorFor } from "@sylo/connectors/providers";
import { type PermissionLevel, permissionLevels } from "@sylo/protocol/connectors/record";

import type { ConnectorAccount, PermissionsEnd } from "@/features/onboarding/connect/source";

/** A class's switch: its words, whether it is on, and the words a presence check confirms when it is turned on. */
export type ClassRow = { cls: PermissionLevel; title: string; line: string; on: boolean; prompt: (name: string, address: string) => string };

export type AccountPanel = {
  id: string;
  address: string;
  /** The level it was connected at: for our own client's grant, the most it covers. */
  level: PermissionLevel;
  /** Whether its grant is our own client's (any record not made through Composio), whose coverage this build knows; a Composio grant's is judged by your Sylo. */
  native: boolean;
  /** Needs connecting again: its classes are shown, and none can change until it is. */
  lapsed: boolean;
  rows: ClassRow[];
};

/** A class's title in the current language: `classTitle` (the connectors package) holds the English one, which stays the key, so this is its display twin. */
function classWord(english: string): string {
  switch (english) {
    case "Read your mail":
      return t`Read your mail`;
    case "Write drafts":
      return t`Write drafts`;
    case "Send email":
      return t`Send email`;
    case "Read your mail and calendar":
      return t`Read your mail and calendar`;
    case "Send email and add events":
      return t`Send email and add events`;
    case "See your calendar":
      return t`See your calendar`;
    case "Draft events":
      return t`Draft events`;
    case "Add and change events":
      return t`Add and change events`;
    case "Look things up":
      return t`Look things up`;
    case "Add and change things":
      return t`Add and change things`;
    case "Act for you":
      return t`Act for you`;
    default:
      return english;
  }
}

/** What the device's check says when a class is turned on, as a whole sentence (the name of the Sylo first, then the address). */
type Ask = (name: string, address: string) => string;

type Words = Record<PermissionLevel, { title: string; line: string; prompt: Ask }>;

/** What each class lets your Sylo do, by what the connector serves: mail, a calendar, both (Outlook), or another app. Titles: `classTitle`. */
function wordsFor(provider: string, appName: string): Words {
  const serves = connectorFor(provider)?.serves ?? [];
  const title = (cls: PermissionLevel) => classWord(classTitle(serves, cls));
  const mail = serves.includes("mail");
  const calendar = serves.includes("calendar");
  const draftAsk: Ask = (name, address) => t`Confirm it’s you to let ${name} write drafts with ${address}`;
  const actLine = t`Each one asks you first, unless pre-approved below`;
  if (mail && calendar) {
    return {
      read: {
        title: title("read"),
        line: t`Search and read messages and events`,
        prompt: (name, address) => t`Confirm it’s you to let ${name} read your mail and calendar with ${address}`,
      },
      draft: { title: title("draft"), line: t`Saves drafts in this account; nothing is sent`, prompt: draftAsk },
      act: { title: title("act"), line: actLine, prompt: (name, address) => t`Confirm it’s you to let ${name} send email and add events with ${address}` },
    };
  }
  if (mail) {
    return {
      read: {
        title: title("read"),
        line: t`Search and read messages`,
        prompt: (name, address) => t`Confirm it’s you to let ${name} read your mail with ${address}`,
      },
      draft: { title: title("draft"), line: t`Saves drafts in this account; nothing is sent`, prompt: draftAsk },
      act: { title: title("act"), line: actLine, prompt: (name, address) => t`Confirm it’s you to let ${name} send email with ${address}` },
    };
  }
  if (calendar) {
    return {
      read: {
        title: title("read"),
        line: t`Read your events and when you’re free`,
        prompt: (name, address) => t`Confirm it’s you to let ${name} see your calendar with ${address}`,
      },
      draft: {
        title: title("draft"),
        line: t`Kept in this account until you send them`,
        prompt: (name, address) => t`Confirm it’s you to let ${name} draft events with ${address}`,
      },
      act: { title: title("act"), line: actLine, prompt: (name, address) => t`Confirm it’s you to let ${name} add and change events with ${address}` },
    };
  }
  return {
    read: {
      title: title("read"),
      line: t`Search and read in ${appName}`,
      prompt: (name, address) => t`Confirm it’s you to let ${name} look things up in ${appName} with ${address}`,
    },
    draft: {
      title: title("draft"),
      line: t`Stays inside ${appName} and can be undone there`,
      prompt: (name, address) => t`Confirm it’s you to let ${name} add and change things in ${appName} with ${address}`,
    },
    act: {
      title: title("act"),
      line: t`What others see or can’t be undone; each one asks you first, unless pre-approved below`,
      prompt: (name, address) => t`Confirm it’s you to let ${name} act for you in ${appName} with ${address}`,
    },
  };
}

/** A mailbox's send switch while it is off: what that means now, and that this switch is the way to sending. */
export const SEND_OFF_LINE = () => t`Off, so nothing is sent. Turn it on to send from this account`;
/** The same for a mailbox with a calendar (Outlook), whose one switch also adds events. */
export const SEND_ADD_OFF_LINE = () => t`Off, so nothing is sent or added. Turn it on to send and add events`;

/**
 * The panel of `provider`: each of its accounts (lapsed ones last), each offered class with its switch. `only`, the account whose Permissions
 * was pressed, narrows it to that one; an account that is no longer there (disconnected meanwhile) leaves them all.
 */
export function panelOf(provider: string, accounts: readonly ConnectorAccount[], only?: string): AccountPanel[] {
  // a browser's listed account has no permissions to show: they are changed on a phone or the desktop app
  const ofProvider = accounts.filter((a) => a.provider === provider && a.held !== true);
  const mine = (only !== undefined && ofProvider.some((a) => a.id === only) ? ofProvider.filter((a) => a.id === only) : ofProvider).sort(
    (a, b) => Number(a.lapsed) - Number(b.lapsed) || a.connectedAt - b.connectedAt,
  );
  return mine.map((account) => {
    const words = wordsFor(provider, account.providerName);
    const allow = account.allow ?? [];
    const serves = connectorFor(provider)?.serves ?? [];
    const offLine = serves.includes("calendar") ? SEND_ADD_OFF_LINE() : SEND_OFF_LINE();
    const rows = (account.offered ?? []).map((cls) => {
      const on = allow.includes(cls);
      // a mailbox that can't send says so on the very switch that lets it, so "drafts only" is never mistaken for sending
      return { cls, ...words[cls], ...(serves.includes("mail") && cls === "act" && !on ? { line: offLine } : {}), on };
    });
    return { id: account.id, address: account.label, level: account.level, native: account.backend !== "composio", lapsed: account.lapsed, rows };
  });
}

/**
 * Whether turning `cls` on is certain to lack the grant: an account of our own client covers the classes up to its level, so the person
 * is taken to connect again at once instead of confirming on the device first for a change your Sylo would refuse.
 */
export function lacksGrant(account: AccountPanel, cls: PermissionLevel): boolean {
  return account.native && permissionLevels.indexOf(cls) > permissionLevels.indexOf(account.level);
}

/** The classes on once `cls` is turned `on` (or off), lowest first. */
export function toggled(rows: readonly ClassRow[], cls: PermissionLevel, on: boolean): PermissionLevel[] {
  return rows.filter((row) => (row.cls === cls ? on : row.on)).map((row) => row.cls);
}

/** What the device's check says before a class is turned on: `Confirm it's you to let <name> <what> from <address>`. */
export function askWords(name: string, row: ClassRow, address: string): string {
  return row.prompt(name, address);
}

/** A change that didn't go through, with the level the account had when it happened. */
export type StandingFailure = { text: string; again: boolean; level: PermissionLevel };

/**
 * The failure still to show under an account's switches: one said at another level of the account (it was connected again since)
 * no longer holds, so it goes without waiting for the next toggle.
 */
export function standingFailure(failed: StandingFailure | undefined, account: AccountPanel): StandingFailure | undefined {
  return failed !== undefined && failed.level === account.level ? failed : undefined;
}

/**
 * How a change that didn't go through is said under the account's switches, or undefined for one made. `again`: the account is connected
 * again at the class's level first, which the line offers.
 */
export function failureWords(end: PermissionsEnd, appName: string): { text: string; again: boolean } | undefined {
  if (end.kind === "changed") return undefined;
  switch (end.code) {
    case "grant_lacks":
      return { text: t`Your ${appName} connection doesn’t allow this yet. Connect it again, then turn it on.`, again: true };
    case "cancelled":
    case "not_signed":
      return { text: t`Nothing changed: it wasn’t confirmed on this device.`, again: false };
    case "keys_moving":
    case "unavailable":
      return { text: t`Couldn’t change that just now. Try again in a moment.`, again: false };
    case "stale":
      return { text: t`It changed on another device. This is how it is now.`, again: false };
    case "not_connected":
      return { text: t`This account needs connecting again first.`, again: false };
    default:
      return { text: t`Couldn’t change that.`, again: false };
  }
}
