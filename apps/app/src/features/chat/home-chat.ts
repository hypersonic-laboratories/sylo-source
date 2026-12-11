import { t } from "@lingui/core/macro";
/**
 * Chat while your Sylo lives on your computer (client protocol, rules 951 to 956; the dynamic onboarding's decision 3: no fallback, never a
 * blocking page). The chat opens as it always does, its kept thread readable and its composer working, and says what it knows of the
 * computer in four places, all in core/home/copy.ts's words:
 *
 *   the header     the pill's status line at rest says the state word ("Online", "Asleep"); Settings keeps "On MacBook Air · Online" (rule 952).
 *   the strip      over the composer, while the computer isn't online: "MacBook Air is asleep. Your Sylo answers when it wakes." (rule 951);
 *                  the disk-full line once a write there was refused for want of space (rule 956); a browser's "sign in again" (pair-again.ts).
 *   a message's foot  "Waiting for MacBook Air" while the relay holds it (rule 954), "Kept here until MacBook Air is back" once refused.
 *
 * A Sylo in the cloud has none of these: `chatHome` is null and the chat is as it was. Until the relay has told any state (the first seconds
 * of a launch), the header says no state, and the strip says nothing: the chat claims no state it hasn't heard.
 *
 * Pure, so the states are tested (home-chat.test.ts). The live mirror (./link.ts) writes `chatHome` into the chat's store; the screen reads it.
 */
import type { HomeState } from "@sylo/protocol/client/home";
import { personKey } from "../../core/chat/thread.ts";
import { PAIR_AGAIN, pairsAgain } from "../../core/companion/pair-again.ts";
import { diskFullWords, homeStateLine, homeStateWord, keptHereLine, sentence, waitingLine } from "../../core/home/copy.ts";
import type { HomeView } from "../../core/home/transport.ts";
import { shortName } from "../onboarding/where/route.ts";

/** What the chat shows of where its Sylo lives, as the chat's store keeps it; null for a Sylo in the cloud with nothing to say. */
export interface ChatHome {
  readonly where: "cloud" | "home";
  /** The computer the chain names, base64url: its name comes from the device list. */
  readonly device?: string;
  readonly state: HomeState;
  /** Whether the relay has told the home's state yet (or a channel is open): until then the chat says only where. */
  readonly told: boolean;
  readonly diskFull: boolean;
  /** A browser's companion that only a new login brings back (core/companion/pair-again.ts). */
  readonly pairAgain: boolean;
  /** The rows of the messages the relay holds for the computer. */
  readonly waiting: readonly string[];
  /** The rows of the messages refused there, kept in this device's outbox for the next channel. */
  readonly kept: readonly string[];
}

/** The chat's view of a home from the chat's own (core/home/transport.ts `HomeView`), or null where there is nothing to show. */
export function chatHome(view: HomeView | undefined, isCompanion: boolean): ChatHome | null {
  if (view === undefined) return null;
  const pairAgain = pairsAgain({ isCompanion, problem: view.problem });
  if (view.where === "cloud" && !pairAgain) return null;
  return {
    where: view.where,
    ...(view.device === undefined ? {} : { device: view.device }),
    state: view.state,
    told: view.since > 0 || view.channel === "open",
    diskFull: view.diskFull,
    pairAgain,
    waiting: view.waiting.map(personKey),
    kept: [...view.refused.keys()].map(personKey),
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((each, at) => each === b[at]);
}

/** Whether two views show the same: the mirror writes the store only on a change. */
export function sameChatHome(a: ChatHome | null, b: ChatHome | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.where === b.where &&
    a.device === b.device &&
    a.state === b.state &&
    a.told === b.told &&
    a.diskFull === b.diskFull &&
    a.pairAgain === b.pairAgain &&
    sameList(a.waiting, b.waiting) &&
    sameList(a.kept, b.kept)
  );
}

/** What the header knows of the home: its state in a word for the pill's status line at rest (none until the relay has told it), and where it lives for a screen reader. */
export interface HomeHeader {
  readonly word?: string;
  readonly said: string;
}

export function homeHeader(home: ChatHome | null, computer: string): HomeHeader | undefined {
  if (home?.where !== "home") return undefined;
  if (!home.told) return { said: `on ${computer}` };
  const word = homeStateWord(home.state);
  return { word, said: `on ${computer}, ${word.toLowerCase()}` };
}

/** The strip over the composer: what it says and, for a browser that must sign in again, the button under it. */
export type HomeStrip =
  | { readonly kind: "state"; readonly line: string }
  | { readonly kind: "disk"; readonly line: string; readonly hint: string }
  | { readonly kind: "pair"; readonly line: string; readonly action: string };

/**
 * The one strip shown, or none: a browser that must sign in again first (nothing else reaches it), then the computer's state while it
 * isn't online, then a disk nearly full there (a write only reaches the computer while it is online).
 */
export function homeStrip(home: ChatHome | null, computer: string): HomeStrip | undefined {
  if (home === null) return undefined;
  if (home.pairAgain) return { kind: "pair", line: PAIR_AGAIN.line, action: PAIR_AGAIN.action };
  if (home.where !== "home") return undefined;
  const state = home.told ? homeStateLine(home.state, computer) : undefined;
  if (state !== undefined) return { kind: "state", line: sentence(state) };
  if (home.diskFull) {
    const words = diskFullWords(computer);
    return { kind: "disk", line: words.message, hint: words.hint };
  }
  return undefined;
}

/** What became of one of the person's messages at the relay: held there for the computer, refused and kept here, or neither. */
export type HomeMark = "waiting" | "kept" | null;

export function homeMark(home: ChatHome | null, row: string): HomeMark {
  if (home?.where !== "home") return null;
  if (home.waiting.includes(row)) return "waiting";
  return home.kept.includes(row) ? "kept" : null;
}

/** The line under a message the relay held or refused. */
export function homeFootLine(mark: Exclude<HomeMark, null>, computer: string): string {
  return mark === "waiting" ? waitingLine(computer) : keptHereLine(computer);
}

/** The computer's name in a sentence when the device list doesn't say it. */
export const SOME_COMPUTER = (): string => t`your computer`;
/** The hosting Mac's own window names itself so; a PC's says "this PC" (core/home/copy.ts `thisComputer`). */
export const THIS_MAC = (): string => t`this Mac`;

/**
 * How the chat names the computer that holds the Sylo: as the person named it in the device list (up to what it runs on), as its own window
 * names it (`here`: "this Mac", "this PC"), or "your computer" while the list hasn't said.
 */
export function computerName(
  device: string | undefined,
  devices: readonly { readonly id: string; readonly name: string; readonly isThis: boolean }[],
  here: string = THIS_MAC(),
): string {
  const listed = device === undefined ? undefined : devices.find((each) => each.id === device);
  if (listed === undefined) return SOME_COMPUTER();
  return listed.isThis ? here : shortName(listed.name);
}
