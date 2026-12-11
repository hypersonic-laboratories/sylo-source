/**
 * Settings > Pod, the pod's place and what goes with it (the local-model design, answers 7 and 9). Pure, so the words and the states are tested
 * (pod.test.ts):
 *
 *   podMode({ where, view, chain })             "cloud" | "here" | "computer": where the Sylo lives, from this window's take-in and this device's chain
 *   podPlace(mode, computer)                    the place row: icon, title ("In the cloud", "On this Mac", "On this PC", "On Studio") and its line
 *   hereRows({ settings, model, computer })     the "On this Mac" group: Local model, Stored on, Keep it awake
 *   moveIn({ mode, mine, offered })             the Move rows' kind at the foot: to the cloud, or to this computer / a computer
 *
 * The words never say "self-hosted", "server" or "host". `computer` is how this window names its own computer where it holds the Sylo ("this
 * Mac", "this PC": core/home/copy.ts `thisComputer`), and the computer's name elsewhere (./model.ts `HomeRowInput`).
 */
import { t } from "@lingui/core/macro";
import type { HomeState } from "@sylo/protocol/client/home";
import type { HomeSettings, HomeWhere } from "../../../core/desktop/home-commands.ts";
import type { ChainHome } from "../../../core/devices/devices-core.ts";

export type PodMode = "cloud" | "here" | "computer";

/**
 * Where the Sylo lives: on this computer when its own window's take-in says home (a Mac's or a PC's) or this device's chain names this very
 * device, on a computer when the chain names another, else the cloud.
 */
export function podMode(input: {
  readonly where?: HomeWhere;
  readonly view?: { readonly where: "cloud" | "home"; readonly state: HomeState };
  readonly chain?: ChainHome;
}): PodMode {
  if (input.where?.place === "home" || input.chain === "here") return "here";
  return input.view?.where === "home" || input.chain === "elsewhere" ? "computer" : "cloud";
}

/** The place row's words (answer 7): the cloud, this computer ("this Mac", "this PC"), or another computer by its name. */
export const POD_WORDS = {
  // getters: read when drawn, so a change of language shows
  get cloud() {
    return { title: t`In the cloud`, line: t`Always on. Stored encrypted, opened only when you allow.` };
  },
  here: (computer: string) => ({ title: t`On ${computer}`, line: t`Stored on ${computer}. Your Sylo answers while it is on and online.` }),
  computer: (name: string) => ({
    title: t`On ${name}`,
    line: t`Stored on ${name}. Your Sylo answers while ${name} is on and online.`,
  }),
  get status() {
    return t`Status`;
  },
  /** The group this computer's own window adds while it keeps the Sylo: "On this Mac", "On this PC". */
  group: (computer: string) => t`On ${computer}`,
  get localModel() {
    return t`Local model`;
  },
  /** No local model chosen yet. */
  get notSet() {
    return t`Not set`;
  },
  get storedOn() {
    return t`Stored on`;
  },
  keepAwake: (computer: string) => t`Keep ${computer} awake`,
  get keepAwakeLine() {
    return t`While it is plugged in`;
  },
  /** The Move rows: to this computer in its own window, to a computer from any other device. */
  moveHere: (computer: string) => t`Move to ${computer}`,
  get moveToComputer() {
    return t`Move to a computer`;
  },
  get moveLine() {
    return t`Keep your Sylo on a computer you own`;
  },
};

export interface PodPlace {
  readonly icon: "cloud" | "computer";
  readonly title: string;
  readonly line: string;
}

/** The place row. `computer` names the computer: by its name in the "computer" mode, as its own window does in the "here" mode ("this PC"). */
export function podPlace(mode: PodMode, computer: string): PodPlace {
  switch (mode) {
    case "cloud":
      return { icon: "cloud", ...POD_WORDS.cloud };
    case "here":
      return { icon: "computer", ...POD_WORDS.here(computer) };
    case "computer":
      return { icon: "computer", ...POD_WORDS.computer(computer) };
  }
}

/** One row of the "On this Mac" (or "On this PC") group. */
export type HereRow =
  | { readonly kind: "local"; readonly title: string; readonly detail: string }
  | { readonly kind: "stored"; readonly title: string; readonly detail?: string }
  | { readonly kind: "awake"; readonly title: string; readonly line: string; readonly value: boolean };

/**
 * The "On this Mac" group, only where `settings` is given (this computer's own window while it keeps the Sylo, `home_settings` having answered):
 * the model's label or "Not set", the volume, and the awake switch where this computer can hold itself awake. `computer` is how the window names
 * it ("this Mac", "this PC").
 */
export function hereRows(input: {
  readonly settings: HomeSettings | undefined;
  readonly model: string | undefined;
  readonly computer: string;
}): readonly HereRow[] {
  const { settings, model } = input;
  if (settings === undefined) return [];
  const rows: HereRow[] = [
    { kind: "local", title: POD_WORDS.localModel, detail: model === undefined || model === "" ? POD_WORDS.notSet : model },
    { kind: "stored", title: POD_WORDS.storedOn, ...(settings.storedOn === undefined ? {} : { detail: settings.storedOn.volume }) },
  ];
  if (settings.canKeepAwake) {
    rows.push({ kind: "awake", title: POD_WORDS.keepAwake(input.computer), line: POD_WORDS.keepAwakeLine, value: settings.keepAwake });
  }
  return rows;
}

/**
 * Which Move row the foot of Pod shows, besides the ones Your Sylo had (./model.ts `homePage`: the move to the cloud from the computer that
 * hosts, and without it from elsewhere): for a Sylo in the cloud, a move in to this computer in the window of one that can hold it (a Mac or a
 * PC: `mine`) or to a computer from any other device, and only where the build offers computers (`offered`) and no take-in is under way.
 */
export function moveIn(input: {
  readonly mode: PodMode;
  readonly mine: boolean;
  readonly offered: boolean;
  readonly where?: HomeWhere;
}): "here" | "computer" | undefined {
  if (input.mode !== "cloud" || !input.offered) return undefined;
  if (input.where?.place === "preparing" || input.where?.place === "moving") return undefined;
  return input.mine ? "here" : "computer";
}
