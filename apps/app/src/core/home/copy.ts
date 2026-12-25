// The words a device shows about a Sylo that lives on the person's computer (client protocol, rules 951, 954, 956 and 958): the line under
// the conversation while the computer isn't online, the line beside a message the relay holds for it, what a write refused for want of disk
// space there says, and why a move in from the cloud stopped; the line beside a message refused there, and where it lives in a few words
// ("On MacBook Air · Online", rule 952) for the chat's header and Settings. The computer is named as the person named it; the conversation,
// its history and the composer show whatever the state.
import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import type { HomeState } from "@sylo/protocol/client/home";
import type { ComputerSystem } from "../desktop/home-facts.ts";

/** How the window of the computer that holds your Sylo names it, as the system does: "this Mac", "this PC" (Windows says This PC). */
export function thisComputer(system: ComputerSystem | undefined): string {
  switch (system) {
    case "mac":
      return t`this Mac`;
    case "pc":
      return t`this PC`;
    case undefined:
      return t`this computer`;
  }
}

/**
 * The line shown while the computer isn't online, or none while it is (rule 951). A state the app doesn't know reads as offline. Offline says
 * only that your Sylo can't be reached there: the relay can't tell a computer that is off from one whose drive holding your Sylo was taken out.
 */
export function homeStateLine(state: HomeState, computer: string): string | undefined {
  switch (state) {
    case "online":
      return undefined;
    case "asleep":
      return t`${computer} is asleep. Your Sylo answers when it wakes.`;
    case "starting":
      return t`${computer} is starting your Sylo.`;
    case "updating":
      return t`${computer} is updating your Sylo.`;
    case "failing":
      return t`Your Sylo isn't working on ${computer} right now.`;
    case "offline":
      return t`Can't reach your Sylo on ${computer}. It answers when it's back.`;
    case "leaving":
      return t`Your Sylo is moving to the cloud.`;
  }
}

/** The line beside a message the relay holds until the computer takes it (rule 954). */
export function waitingLine(computer: string): string {
  return t`Waiting for ${computer}`;
}

/**
 * The line beside a message the relay or the computer refused (rule 954): it stays in this device's outbox and goes through the next
 * channel, so it is kept here until the computer is back.
 */
export function keptHereLine(computer: string): string {
  return t`Kept here until ${computer} is back`;
}

/** The home's online state in a word, for the line that says where your Sylo lives (rule 952: "On <the computer's name> · <state>"). */
export function homeStateWord(state: HomeState): string {
  switch (state) {
    case "online":
      return t`Online`;
    case "asleep":
      return t`Asleep`;
    case "starting":
      return t`Starting`;
    case "updating":
      return t`Updating`;
    case "failing":
      return t`Not working`;
    case "offline":
      return t`Offline`;
    case "leaving":
      return t`Moving to the cloud`;
  }
}

/** Where your Sylo lives and how it is, in one line: "On Studio · Online" (rule 952). A state not told yet says only where. */
export function homePlaceLine(computer: string, state?: HomeState): string {
  return state === undefined ? `On ${computer}` : `On ${computer} · ${homeStateWord(state)}`;
}

/** A line that starts with the computer's name ("your computer is asleep…") starts with a capital. */
export function sentence(line: string): string {
  return line.length === 0 ? line : `${line[0]?.toUpperCase() ?? ""}${line.slice(1)}`;
}

/** What a write the computer refused `disk_full` says, and the hint under it (rule 956's table). */
export function diskFullWords(computer: string): { readonly message: string; readonly hint: string } {
  return {
    message: t`Your Sylo couldn't save this: ${computer} is almost out of space.`,
    hint: t`Free up some space on ${computer}, then try again.`,
  };
}

/** What to do when the Sylo on the person's computer is older than what was asked of it: the words for a move in, and for a link that waits on it. */
export function updateFirstLine(computer: string): string {
  return t`Update Sylo on ${computer} first.`;
}

/** Why a move in from the cloud stopped, when the person can do something about it (client protocol, rule 958): one line, or none. */
export function moveRefusedLine(
  reason: "newer" | "elsewhere" | "moving" | "disk_full" | "damaged" | "ended" | "putting_back" | undefined,
  computer: string,
): string | undefined {
  switch (reason) {
    case "putting_back":
      return t`Your Sylo is still bringing things over to the cloud. Try again once it's done.`;
    case "newer":
      return updateFirstLine(computer);
    case "damaged":
      return t`Your Sylo's copy didn't arrive whole. Try again.`;
    case "ended":
      return t`The move took too long. Try again.`;
    case "elsewhere":
      return t`Your Sylo already lives on another computer.`;
    case "moving":
      return t`Another move is under way. Try again in a few minutes.`;
    case "disk_full":
      return t`There isn't enough free space on ${computer}.`;
    case undefined:
      return undefined;
  }
}

/** A time of day, or a day and time when it isn't today, as the person's device says it. */
function whenText(at: number, now: number): string {
  const sameDay = new Date(now).toDateString() === new Date(at).toDateString();
  return sameDay
    ? i18n.date(at, { hour: "numeric", minute: "2-digit" })
    : i18n.date(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** The words of moving a Sylo back to the cloud (client protocol, rules 961 and 997; the home spec, rules 65 and 66). Getters so each read follows the language. */
export const BACK_WORDS = {
  get leave() {
    return t`Move to the cloud`;
  },
  get leaving() {
    return t`Moving your Sylo to the cloud…`;
  },
  get left() {
    return t`Your Sylo is in the cloud now.`;
  },
  get stay() {
    return t`Not Now`;
  },
};

/** A move back's step said on a device other than the computer that leaves, where nothing else on the page says a move is under way. */
export function movingElsewhereLine(step: string): string {
  return t`Moving to the cloud · ${step}`;
}

/** The button that brings the Sylo back without its computer. */
export function dropButton(computer: string): string {
  return t`Move to the cloud without ${computer}`;
}

/** The warning a press on that button opens, before anything is signed: what becomes of the computer's copy, and its two answers. */
export interface DropWarning {
  readonly title: string;
  readonly body: string;
  /** What is lost if the computer never comes back: said wherever it isn't known to be online. */
  readonly risk?: string;
  readonly accept: string;
  readonly cancel: string;
}

/**
 * The warning before the move without the computer (rule 997), from what this device knows of it: online, it sends everything to the cloud
 * before it deletes its copy; off, or not known here, the cloud starts now and the computer sends its copy the next time it is online.
 */
export function dropWarning(state: HomeState | undefined, computer: string): DropWarning {
  const first = sentence(computer);
  const answers = { title: t`Move your Sylo to the cloud?`, accept: BACK_WORDS.leave, cancel: t`Not now` };
  if (state === "online") {
    return {
      ...answers,
      body: t`${first} is online, so it sends everything to the cloud first. It deletes its copy only once the cloud has it all.`,
    };
  }
  return {
    ...answers,
    body: t`Your Sylo starts in the cloud now, from what Sylo's servers hold. The next time ${computer} is online, it sends its copy back to the cloud.`,
    risk: t`If ${computer} never comes back online, what only it held is lost.`,
  };
}

/**
 * The line a device shows once the Sylo is back in the cloud (rule 997), and, while the cloud still has records to put back or set aside, that it is
 * still bringing things over; `kept` on the computer that left, which keeps its copy until then.
 */
export function homeBackLine(
  back: { readonly from?: number; readonly at: number; readonly left?: number; readonly aside?: number },
  computer: string,
  now: number,
  kept = false,
): string {
  const when = back.from === undefined ? "" : whenText(back.from, now);
  const settled = (back.left ?? 0) === 0 && (back.aside ?? 0) === 0;
  if (back.from === undefined) {
    if (settled) {
      return t`Your Sylo is back in the cloud. It starts fresh: nothing was kept off ${computer}.`;
    }
    return kept
      ? t`Your Sylo is back in the cloud. It starts fresh: nothing was kept off ${computer}. It's still bringing some things over, so ${computer} keeps its copy until it's done.`
      : t`Your Sylo is back in the cloud. It starts fresh: nothing was kept off ${computer}. It's still bringing some things over.`;
  }
  if (settled) {
    return t`Your Sylo is back in the cloud, as it was at ${when}.`;
  }
  return kept
    ? t`Your Sylo is back in the cloud, as it was at ${when}. It's still bringing some things over, so ${computer} keeps its copy until it's done.`
    : t`Your Sylo is back in the cloud, as it was at ${when}. It's still bringing some things over.`;
}

/** Each step of a move back to the cloud as it is under way, then once done (features/settings/home/move-back.ts), on `computer` ("this Mac"). */
export function backStepWords(computer: string) {
  return {
    keys: [t`Checking it's you`, t`Checked it's you`],
    pause: [t`Pausing your Sylo on ${computer}`, t`Paused your Sylo on ${computer}`],
    upload: [t`Packing and uploading your Sylo`, t`Packed and uploaded your Sylo`],
    handover: [t`Handing your Sylo to the cloud`, t`Handed your Sylo to the cloud`],
    importing: [t`Unpacking your Sylo in the cloud`, t`Unpacked your Sylo in the cloud`],
    putting_back: [t`Putting your things back`, t`Put your things back`],
    done: [t`Checking everything's there`, t`Your Sylo is in the cloud now`],
  } as const;
}

/** A size as a person reads it: "820 KB", "64 MB", "1.2 GB". */
export function sizeWords(bytes: number): string {
  if (bytes >= 1024 ** 3) {
    return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  }
  return bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** What the computer has sent of its package so far: "12 of 40 files · 35 MB of 120 MB", or "64 MB sent" before it knows how much there is. */
export function uploadWords(upload: { readonly files: number; readonly sent: number; readonly of?: number; readonly size?: number }): string {
  if (upload.of === undefined || upload.size === undefined) {
    const sent = sizeWords(upload.sent);
    return t`${sent} sent`;
  }
  const sent = sizeWords(upload.sent);
  const size = sizeWords(upload.size);
  const bytes = t`${sent} of ${size}`;
  if (upload.of === 0) {
    return bytes;
  }
  const files = upload.files;
  const of = upload.of;
  return t`${files} of ${plural(of, { one: "# file", other: "# files" })} · ${bytes}`;
}

/** The scopes the cloud waits on a device for, as the person knows them. */
function askedWord(scope: string): string {
  switch (scope) {
    case "connectors":
      return t`connected accounts`;
    case "files":
      return t`files`;
    case "profile":
      return t`profile`;
    case "workspace":
      return t`workspace`;
    default:
      return scope;
  }
}

/** "a", "a and b", "a, b and c": each join is a message, as the word for "and" and the order differ by language. */
function askedList(words: readonly string[]): string {
  const last = words.at(-1) ?? "";
  if (words.length < 2) {
    return last;
  }
  const head = words.slice(0, -1).join(", ");
  return t`${head} and ${last}`;
}

/** What the cloud is waiting for while it puts things back: how much is left, a device to open some of it, or its servers, which it keeps trying. */
export function puttingBackWords(input: { readonly left?: number; readonly asked?: readonly string[]; readonly retrying?: true }): string | undefined {
  if (input.retrying === true) {
    return t`Sylo's servers didn't answer. It keeps trying.`;
  }
  const asked = (input.asked ?? []).map(askedWord);
  if (asked.length > 0) {
    const list = askedList(asked);
    return t`Waiting for one of your devices to open your ${list}`;
  }
  const left = input.left;
  return left === undefined || left === 0 ? undefined : t`${left} left`;
}

/**
 * Where a move back can't go on by itself, and that nothing is lost: what was set aside the cloud keeps trying, an earlier copy or none taken while
 * the computer keeps its own, or a computer that can't read where its move stood.
 */
export function backStuckLine(stuck: "aside" | "other" | "none" | "unreadable", computer: string): string {
  const first = sentence(computer);
  switch (stuck) {
    case "aside":
      return t`Some things couldn't go back yet. Your Sylo keeps trying, and ${computer} keeps its copy, so nothing is lost.`;
    case "other":
      return t`Your Sylo came back from an earlier copy. ${first} keeps its own copy, so nothing is lost.`;
    case "none":
      return t`Your Sylo started fresh in the cloud. ${first} keeps its copy, so nothing is lost.`;
    case "unreadable":
      return t`${first} couldn't read where this move stood, so it keeps your Sylo's copy. Nothing is lost.`;
  }
}

/** Why a move back stopped, when the person can do something about it (the home spec, rule 66): one line, or none. */
export function leaveRefusedLine(reason: string | undefined): string | undefined {
  switch (reason) {
    case "too_big":
      return t`Your Sylo holds more than your plan's storage, so it can't move to the cloud as it is.`;
    case "places_in_use":
      return t`Remove your bucket first. Files kept there can't move with your Sylo yet.`;
    case "expired":
      return t`That took too long. Try again.`;
    case "committed":
      return t`It's already moving to the cloud.`;
    default:
      return reason === undefined ? undefined : t`Your Sylo couldn't move to the cloud. Try again.`;
  }
}
