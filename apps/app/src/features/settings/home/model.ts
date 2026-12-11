/**
 * Where your Sylo lives, for the Settings row of a Sylo on a computer (the home spec, rules 19 and 20; client protocol, rule 951): one line,
 * in core/home/copy.ts's words for the home's online state. Pure, so the words and the states are tested (model.test.ts):
 *
 *   homeRowLine({ where, view, computer })   "On this Mac · Online", "This Mac is asleep. Your Sylo answers when it wakes.", "Moving in to this Mac"…
 *
 * `where` is this computer's own take-in as `home_status` tells it (a Mac's or a PC's own window only); `view` is this device's verified chain and the relay's
 * state (core/home/transport.ts). The row shows only where one of them says the Sylo lives, or is moving to, a computer.
 */
import { t } from "@lingui/core/macro";
import type { HomeState } from "@sylo/protocol/client/home";
import type { HomeWhere } from "../../../core/desktop/home-commands.ts";
import type { ComputerSystem } from "../../../core/desktop/home-facts.ts";
import type { ChainHome } from "../../../core/devices/devices-core.ts";
import { type DropWarning, dropButton, dropWarning, homeBackLine, homePlaceLine, homeStateLine, sentence, thisComputer } from "../../../core/home/copy.ts";

/** The row's words. */
export const HOME_WORDS = {
  // getters: read when drawn, so a change of language shows
  get title() {
    return t`Your Sylo`;
  },
  /** While the computer takes it in. */
  moving: (computer: string) => t`Moving in to ${computer}`,
  /** A take-in that stopped short. */
  get stopped() {
    return t`Moving in didn't finish`;
  },
  /** The account's chain no longer names this computer. */
  gone: (computer: string) => t`No longer on ${computer}`,
  online: (computer: string) => homePlaceLine(computer, "online"),
  get move() {
    return t`Move`;
  },
  /** Above the move back, in the window of the computer that hosts: "this Mac", "this PC". */
  leaveNote: (computer: string) => t`Everything it keeps moves to Sylo's cloud, sealed with your keys. Then it's removed from ${computer}.`,
  get dropPrompt() {
    return t`Move your Sylo to the cloud`;
  },
  /** At the foot of a Mac's or a PC's own window while it can't yet tell whether it holds the Sylo: no move is offered until it can. */
  get checking() {
    return t`Checking where your Sylo lives…`;
  },
};

/** What the row reads: this window's take-in, this device's view of where its Sylo lives, and how the computer is named here. */
export interface HomeRowInput {
  readonly where?: HomeWhere;
  readonly view?: { readonly where: "cloud" | "home"; readonly state: HomeState };
  /** "this Mac" or "this PC" in that computer's own window, the computer's name elsewhere. */
  readonly computer: string;
}

/**
 * How the row and the page name the computer: as this window names its own (`here`: "this Mac", "this PC") where a take-in is under way here
 * or this computer holds the Sylo, and "your computer" anywhere else, a desktop window of another computer included.
 */
export function computerNamed(where: HomeWhere | undefined, here: string): string {
  return where !== undefined && where.place !== "none" ? here : someComputer();
}

/** A computer the words can't name otherwise. */
export const someComputer = (): string => t`your computer`;

/** The row's line, or undefined where the Sylo lives in the cloud and nothing moves it: then there is no row. */
export function homeRowLine(input: HomeRowInput): string | undefined {
  const { where, view, computer } = input;
  if (where?.place === "preparing" || where?.place === "moving") {
    return HOME_WORDS.moving(computer);
  }
  if (where?.place === "failed") {
    return where.code === "not_home" ? sentence(HOME_WORDS.gone(computer)) : HOME_WORDS.stopped;
  }
  if (view?.where === "home") {
    return sentence(homeStateLine(view.state, computer) ?? HOME_WORDS.online(computer));
  }
  return where?.place === "home" ? HOME_WORDS.online(computer) : undefined;
}

/**
 * Dev only, in the sample-data build: `?home=` on Pod (and /settings/home) shows each state, `&where=mac` as the Mac's own window and
 * `&where=pc` as the PC's.
 */
export const SAMPLE_HOMES = ["online", "asleep", "starting", "updating", "failing", "offline", "moving", "stopped", "gone"] as const;

/** Whose own window the sample is: a Mac's (`&where=mac`), a PC's (`&where=pc`), or another device's. */
export function sampleSystem(params: { readonly where?: string }): ComputerSystem | undefined {
  return params.where === "mac" || params.where === "pc" ? params.where : undefined;
}

/** The row's input for the seed `home` names, or undefined for none. */
export function sampleHomeRow(params: { readonly home?: string; readonly where?: string }): HomeRowInput | undefined {
  const seed = SAMPLE_HOMES.find((one) => one === params.home);
  if (seed === undefined) return undefined;
  const here = sampleSystem(params);
  const computer = here === undefined ? "Studio" : thisComputer(here);
  switch (seed) {
    case "moving":
      return { computer, where: { place: "moving", step: "moving", done: ["space", "keys"] } };
    case "stopped":
      return { computer, where: { place: "failed", step: "keys", done: ["space"], code: "declined" } };
    case "gone":
      return { computer, where: { place: "failed", done: [], code: "not_home" } };
    default:
      return { computer, view: { where: "home", state: seed } };
  }
}

/**
 * The moves at the foot of Pod (../PodScreen.tsx; the Your Sylo page, whose address still opens it): on the Mac or PC that hosts, the move
 * back to the cloud (`leave`, the home spec's rule 65); on any other device while a computer holds the Sylo, the move back without it (`drop`,
 * the client protocol's rule 997), whose press opens its warning first; in a Mac's or a PC's own window that can't yet tell which it is,
 * neither, and a line that says it is checking; and once back, the line that says so.
 */
export interface HomePage {
  readonly action: "leave" | "drop" | "checking" | "none";
  readonly button?: string;
  /** What the drop's press opens before anything is signed. */
  readonly warning?: DropWarning;
  /** While checking, the line that says so. */
  readonly line?: string;
  readonly back?: string;
}

export function homePage(input: {
  readonly where?: HomeWhere;
  readonly view?: { readonly where: "cloud" | "home"; readonly state: HomeState };
  /** Where this device's own verified chain says the Sylo lives: on this very device, on another, or in the cloud; undefined until read. */
  readonly chain?: ChainHome;
  /** A Mac's or a PC's own window, which reads `home_status`: there an undefined `where` is a status not answered yet, or failed. */
  readonly hostable?: boolean;
  readonly computer: string;
  readonly back?: { readonly from?: number; readonly at: number; readonly left?: number; readonly aside?: number };
  readonly now: number;
}): HomePage {
  const { where, view, chain, computer, now } = input;
  // The computer that left still holds its folder (`home`) until the cloud has everything, and says so in its own window.
  const back = input.back === undefined ? {} : { back: homeBackLine(input.back, computer, now, where?.place === "home") };
  if (where?.place === "home" || chain === "here") {
    return { action: "leave", ...back };
  }
  if (view?.where !== "home" && chain !== "elsewhere") {
    return { action: "none", ...back };
  }
  // The window of the computer that hosts must never offer the drop: it waits for both its own status and its chain to name another computer.
  if (input.hostable === true && (where === undefined || chain !== "elsewhere")) {
    return { action: "checking", line: HOME_WORDS.checking, ...back };
  }
  return { action: "drop", button: dropButton(computer), warning: dropWarning(view?.state, computer), ...back };
}
