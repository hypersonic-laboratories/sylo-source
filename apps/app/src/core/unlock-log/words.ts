// What the Unlock Log says, in one place, written on this device from what the core read: who opened what, when, for what, and how the
// checks came out. Every sentence says only what the core checked; a screen shows them as they are.

import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { unnamedSylo } from "../../i18n/words.ts";
import type { DeviceRef, LoggedIntent, LogItem, ReleaseCheck, Suspect, UnlockLogEntry } from "./entries.ts";
import type { ReleasesCheck } from "./receipts.ts";
import type { ReadFailure, UnlockLogChecks, UnlockLogFork } from "./unlock-log-core.ts";

// getters, not fields: the words are read when a screen draws, in the language it is then in
export const LOG_WORDS = {
  get title() {
    return t`Unlock Log`;
  },
  get intro() {
    const sylo = unnamedSylo();
    return t`Every time your data was opened: by your devices, by ${sylo} while they sleep, and by the backend for ${sylo}. This device checks every entry before it shows it.`;
  },
  get reading() {
    return t`Reading your log`;
  },
  get unavailable() {
    return t`This device can't read your log here.`;
  },
  get unreachable() {
    return t`Couldn't reach your log just now. What's below is from the last read.`;
  },
  get empty() {
    return t`Nothing has been opened yet.`;
  },
  get refresh() {
    return t`Read again`;
  },
  get more() {
    return t`Show older entries`;
  },
  get suspect() {
    return t`Shown as suspect`;
  },
};

/** The last read failed: why, and whether what is shown is from an earlier read (`hasRead`) or nothing has been read yet. */
export function failureWords(failure: ReadFailure, hasRead: boolean): string {
  switch (failure) {
    case "unreachable":
      return hasRead
        ? t`Couldn't reach your log just now. What's below is from the last read.`
        : t`Couldn't reach your log just now. Nothing has been read yet.`;
    case "storage":
      return hasRead
        ? t`This device couldn't read what it keeps of your log just now. What's below is from the last read.`
        : t`This device couldn't read what it keeps of your log just now. Nothing has been read yet.`;
    case "crypto":
      return hasRead
        ? t`This device couldn't check your log just now. What's below is from the last read.`
        : t`This device couldn't check your log just now. Nothing has been read yet.`;
  }
}

function platformWords(platform: string): string | undefined {
  switch (platform) {
    case "ios":
      return t`your iPhone`;
    case "android":
      return t`your Android phone`;
    case "web":
      return t`a browser`;
    case "macos":
      return t`your Mac`;
    case "windows":
      return t`your Windows PC`;
    case "linux":
      return t`your Linux PC`;
    case "terminal":
      return t`a terminal`;
    default:
      return undefined;
  }
}

function suspectWords(reason: Suspect): string {
  switch (reason) {
    case "writer":
      return t`It came from someone other than who writes this kind of entry.`;
    case "unauthenticated":
      return t`No device of yours sealed it.`;
    case "unopened":
      return t`This device couldn't open it.`;
    case "pin-unsigned":
      return t`It carries a checkpoint no device of yours signed.`;
    case "repeated":
      return t`It repeats an earlier entry.`;
    case "unlogged-intent":
      return t`No device of yours logged the permission it names.`;
    case "undecodable":
      return t`What it records doesn't read as it should.`;
    case "unknown-event":
      return t`This version of the app doesn't know this kind of entry.`;
  }
}

function chainProblem(code: string): string {
  switch (code) {
    case "log_stale":
      return t`Your log is shorter than this device last saw it. Entries may have been removed.`;
    case "log_fork":
      return t`Your log was changed after this device checked it. It isn't shown until you look into it.`;
    case "log_broken":
      return t`Your log's entries don't link up. It isn't shown.`;
    default:
      return t`Your log didn't pass this device's check. It isn't shown.`;
  }
}

/** One entry as the log says it. */
export interface EntryWords {
  readonly what: string;
  readonly who: string;
  readonly when: string;
  readonly detail?: string;
  readonly suspect: readonly string[];
}

export function entryWords(entry: UnlockLogEntry): EntryWords {
  const when = momentOf(entry.at);
  const suspect = entry.suspect.map(suspectWords);
  switch (entry.kind) {
    case "intent": {
      const intent = entry.intent;
      if (intent === undefined) {
        return { what: t`A permission was signed`, who: t`A device`, when, suspect };
      }
      const scopes = scopesOf(intent.scopes);
      return { what: intentWhat(intent), who: deviceWords(intent.device), when, detail: t`Can open your ${scopes}`, suspect };
    }
    case "read":
    case "write": {
      const under = entry.under === undefined ? t`a permission no device logged` : forWhat(entry.under);
      const sylo = unnamedSylo();
      return { what: itemsOf(entry.kind, entry.items), who: t`The backend, for ${sylo}, under ${under}`, when, suspect };
    }
    case "release": {
      const routine = entry.under?.routine;
      const title = routine?.title;
      const what = title === undefined ? t`Keys released for a routine` : t`Keys released for "${title}"`;
      const scopes = entry.receipt === undefined ? "" : scopesOf(entry.receipt.scopes);
      const detail = entry.receipt === undefined ? undefined : `${t`Opens your ${scopes}.`} ${releaseCheckWords(entry.check)}`;
      const sylo = unnamedSylo();
      return { what, who: t`The key-release service, to ${sylo}`, when, ...(detail === undefined ? {} : { detail }), suspect };
    }
    case "other":
      return { what: t`An entry this app doesn't know`, who: t`Unknown`, when, suspect };
    case "unopened":
      return { what: t`An entry this device couldn't open`, who: t`Unknown`, when, suspect };
  }
}

/** Which check a line speaks of: the log's own chain, the keys whose checkpoints the person set aside here, the releases against the key-release service's record, or one of its restarts. */
export type CheckPart = "chain" | "aside" | "releases" | "restart";

/** One line of the checks: what it speaks of, its sentence, and whether it is a problem worth the person's attention. */
export interface CheckSaid {
  readonly part: CheckPart;
  readonly text: string;
  readonly isProblem: boolean;
}

/** The checks' lines, each with the check it speaks of, in the order they are said. */
export function checkParts(checks: UnlockLogChecks): readonly CheckSaid[] {
  const said: CheckSaid[] = [];
  const { chain } = checks;
  if (chain !== undefined) {
    if (chain.ok) {
      said.push({ part: "chain", text: chainWords(chain.seq), isProblem: false });
    } else {
      said.push({ part: "chain", text: chainProblem(chain.code), isProblem: true });
    }
  }
  if (checks.setAside !== undefined) {
    const keys = checks.setAside;
    const text = plural(keys, {
      one: "You set one key's checkpoints aside on this device, so they no longer count here.",
      other: "You set the checkpoints of # keys aside on this device, so they no longer count here.",
    });
    said.push({ part: "aside", text, isProblem: false });
  }
  // a log that failed its own check is not shown, so nothing is said of releases compared with it
  const releases = chain?.ok === true ? releasesWords(checks.releases) : undefined;
  if (releases !== undefined) {
    said.push({ part: "releases", ...releases });
  }
  for (const restart of checks.releases.restarts) {
    const since = momentOf(restart.since);
    const text = t`The key-release service's record started again on ${since}. Releases before then are kept as they were.`;
    said.push({ part: "restart", text, isProblem: false });
  }
  return said;
}

/** The checks' summary lines, and whether any of them is a problem worth the person's attention. */
export function checkWords(checks: UnlockLogChecks): { readonly lines: readonly string[]; readonly isProblem: boolean } {
  const said = checkParts(checks);
  return { lines: said.map((line) => line.text), isProblem: said.some((line) => line.isProblem) };
}

/** What the person is shown of a fork (backend API spec, rule 73), each sentence about what the core found, and the control to set a key aside. */
export interface ForkWords {
  readonly lines: readonly string[];
  /** The control that sets the key's checkpoints aside, and what that does; only while the last head no longer lists the key. */
  readonly setAside?: { readonly action: string; readonly note: string };
}

export function forkWords(fork: UnlockLogFork): ForkWords {
  const seq = fork.seq;
  const lines = [t`Entry ${seq}: this device holds one hash for it, and your log now gives another.`];
  const { pin } = fork;
  if (pin === undefined) {
    return { lines };
  }
  const whose = deviceNoun(pin.device);
  const entryAt = pin.entry;
  lines.push(t`Entry ${entryAt} shows it: it carries a checkpoint signed by a key of ${whose}.`);
  if (pin.unlisted === undefined || !pin.canSetAside) {
    lines.push(t`That key is still on your account, so its checkpoints can't be set aside here. Remove its device, or replace the key, first.`);
    return { lines };
  }
  const when = momentOf(pin.unlisted.at);
  lines.push(pin.isDeviceRemoved ? t`That device was removed from your account on ${when}.` : t`That key was replaced on ${when}.`);
  const note = t`This device then checks the rest of your log. Every other key's checkpoints still count, and your other devices are unchanged.`;
  return { lines, setAside: { action: t`Set this key's checkpoints aside on this device`, note } };
}

function chainWords(seq: number): string {
  if (seq === 0) {
    return t`Your log is empty.`;
  }
  return plural(seq, { one: "Your log's one entry links up, as this device checked it.", other: "All # entries link up, as this device checked them." });
}

function releasesWords(check: ReleasesCheck): { readonly text: string; readonly isProblem: boolean } {
  switch (check.state) {
    case "unknown":
      return { text: t`Releases haven't been compared with the key-release service's record yet.`, isProblem: false };
    case "none":
      return { text: t`No routine's keys have been released.`, isProblem: false };
    case "matched":
      return {
        text: plural(check.head.seq, {
          one: "The one release in the key-release service's record is in your log.",
          other: "All # releases in the key-release service's record are in your log.",
        }),
        isProblem: false,
      };
    case "pending": {
      const count = check.missing.length;
      const text = plural(count, {
        one: "# release isn't in your log yet. It usually shows within a minute.",
        other: "# releases aren't in your log yet. They usually show within a minute.",
      });
      return { text, isProblem: false };
    }
    case "missing": {
      const count = check.missing.length;
      const text = plural(count, {
        one: "# release the key-release service signed is missing from your log.",
        other: "# releases the key-release service signed are missing from your log.",
      });
      return { text, isProblem: true };
    }
    case "uncheckable":
      return { text: t`This build of the app can't check the key-release service's receipts, so releases aren't compared.`, isProblem: false };
    case "broken":
      return { text: t`The key-release service's receipts in your log don't check out.`, isProblem: true };
  }
}

function releaseCheckWords(check: ReleaseCheck): string {
  if (typeof check === "object") {
    return t`Its receipt doesn't check out.`;
  }
  switch (check) {
    case "verified":
      return t`Its receipt checks out.`;
    case "unlinked":
      return t`Its receipt is signed, but a release before it is missing.`;
    case "before-restart":
      return t`From before the key-release service's record started again.`;
    case "repeated":
      return t`Logged again.`;
    case "unchecked":
      return t`Its receipt hasn't been checked yet.`;
    case "uncheckable":
      return t`This build of the app can't check its receipt.`;
  }
}

export function deviceWords(device: DeviceRef): string {
  return capitalized(deviceNoun(device));
}

/** The device as a phrase inside a sentence ("this device", "your Mac"); `deviceWords` capitalises it where it leads one. */
function deviceNoun(device: DeviceRef): string {
  switch (device.kind) {
    case "this":
      return t`this device`;
    case "listed":
      return (device.platform === undefined ? undefined : platformWords(device.platform)) ?? t`another of your devices`;
    case "unlisted":
      return t`a device no longer on your account`;
  }
}

function intentWhat(intent: LoggedIntent): string {
  switch (intent.kind) {
    case "session": {
      const sylo = capitalized(unnamedSylo());
      return t`${sylo} was let in while you chatted`;
    }
    case "sub": {
      const sylo = capitalized(unnamedSylo());
      return t`${sylo} was let into one more part of your data`;
    }
    case "routine": {
      const title = intent.routine?.title;
      return title === undefined ? t`A routine was signed` : t`"${title}" was signed`;
    }
    case "renewal": {
      const title = intent.routine?.title;
      return title === undefined ? t`A routine was renewed` : t`"${title}" was renewed`;
    }
    case "task":
      return t`An errand was signed`;
    default:
      return t`A permission was signed`;
  }
}

function forWhat(intent: LoggedIntent): string {
  if (intent.routine !== undefined) {
    const title = intent.routine.title;
    return title === undefined ? t`a routine` : `"${title}"`;
  }
  const device = deviceNoun(intent.device);
  return t`${device}'s permission`;
}

function itemsOf(kind: "read" | "write", items: readonly LogItem[]): string {
  const scopes = listed([...new Set(items.map((item) => item.scope))].map(scopeWord));
  return kind === "read"
    ? plural(items.length, { one: `Opened # item of your ${scopes}`, other: `Opened # items of your ${scopes}` })
    : plural(items.length, { one: `Changed or removed # item of your ${scopes}`, other: `Changed or removed # items of your ${scopes}` });
}

function scopesOf(scopes: readonly { readonly scope: string }[]): string {
  return listed([...new Set(scopes.map((each) => scopeWord(each.scope)))]);
}

/** A part of the person's data (a scope of the protocol, `core` or `routine:<id>`) in their words: "memory", "routine's own data". */
export function scopeWord(scope: string): string {
  switch (scope) {
    case "core":
      return t`memory`;
    case "conversation":
      return t`conversation`;
    case "connectors":
      return t`connected accounts`;
    case "files":
      return t`files`;
    case "profile":
      return t`browser sign-ins`;
    case "logins":
      return t`saved logins`;
    default:
      return scope.startsWith("routine:") ? t`routine's own data` : t`data`;
  }
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "a", "a and b", "a, b and c". Hermes has no Intl.ListFormat, so the joining words are messages. */
function listed(items: readonly string[]): string {
  if (items.length <= 1) {
    return items.join("");
  }
  const rest = items.slice(0, -1).join(", ");
  const last = items.at(-1) ?? "";
  return t`${rest} and ${last}`;
}

/** A time as the person reads it on this device: its weekday, date and time of day. */
export function momentOf(at: number): string {
  return i18n.date(at, { weekday: "short", day: "numeric", month: "short", hour: hourStyle(i18n.locale), minute: "2-digit" });
}

/**
 * How a locale's clock writes the hour: "07:00" on a twenty-four-hour clock, "7:00 AM" on a twelve-hour one, as every other time in the
 * app is written there ("2-digit" alone gave "07:00 AM"). Told apart by how the locale writes one in the afternoon, which every engine does.
 */
export function hourStyle(locale: string | undefined): "numeric" | "2-digit" {
  const afternoon = new Intl.DateTimeFormat(locale, { hour: "numeric", timeZone: "UTC" }).format(Date.UTC(2026, 0, 1, 13));
  return afternoon.includes("13") ? "2-digit" : "numeric";
}
