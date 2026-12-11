/**
 * Which scripted host (fixture.ts) a dev launch asked for, kept for as long as the app runs: a push to a session drops `?fixture=` from the address, and on
 * a phone the layout cannot read a deep link's query until its screens have mounted, so the screens say it and the layout listens.
 * Only a development build ever sets one.
 */
import { useSyncExternalStore } from "react";

import { type FixtureOptions, isScenario, type Scenario } from "./fixture";
import { pickMachine } from "./machine";

let current:
  | {
      readonly name: string;
      readonly scenario: Scenario;
      readonly options: FixtureOptions;
      readonly plane: boolean;
      readonly bubble: boolean;
      readonly sylo: boolean;
      readonly invisible: boolean;
      readonly peers: boolean;
      readonly host: "away" | "back" | undefined;
    }
  | undefined;
const listeners = new Set<() => void>();

/**
 * Asks for the scripted host `name`, with the troubles a picture needs added after it: `chips_drop` is the chips scenario whose first send is not answered,
 * `_refuse` a Mac that answers every read
 * with "idle", `_older` an older computer that keeps no record of keys (and goes away with a send that is not answered), `_away` and `_back` a computer that is offline or
 * online now (a later address with the other word takes it away or brings it back, as a Mac that restarts does), `_lost` a first send that reaches the session and is answered as a call that may have run, `_fork` a computer that carries a live session on as a new one on a model picked for it, `_nomodels` a computer whose program lists no models, `_move` a session another program of Sylo runs that can be moved here (two background tasks run there). Anything that is not a scenario, or any call in a build that is not a
 * development one, is ignored.
 */
export function setScript(name: string | undefined): void {
  if (!__DEV__ || name === undefined || current?.name === name) return;
  const [scenario, ...flags] = name.split(/[_+ ]/);
  if (!isScenario(scenario)) return;
  const wanted: FixtureOptions = {
    ...(flags.includes("drop") ? { failSends: 1 } : {}),
    ...(flags.includes("refuse") ? { refuse: "offline" } : {}),
    ...(flags.includes("lost") ? { lostAnswers: 1 } : {}),
    ...(flags.includes("fork") ? { forks: true } : {}),
    ...(flags.includes("move") ? { moves: { tasks: 2 } } : {}),
    ...(flags.includes("nomodels") ? { noModels: true } : {}),
    ...(flags.includes("older") ? { older: true } : {}),
    ...(flags.includes("deliver") ? { deliverAs: (["held", "queued", "refused", "noplace"] as const).find((f) => flags.includes(f)) ?? "taken" } : {}),
  };
  // the same troubles are the same host: an address that only says `_away` or `_back` must not make the scripted host again, which would lose what waits in it
  const same = current?.scenario === scenario && JSON.stringify(current.options) === JSON.stringify(wanted);
  current = {
    name,
    scenario,
    // `_v2`: the thread is the new one, read from a scripted Mac on the data plane (./data/fixture.ts)
    plane: flags.includes("v2"),
    // `_bubble`: the scripted Mac sends a reply with a table while the session works, then settles it with a short one (./data/devMac.ts)
    bubble: flags.includes("bubble"),
    // `_sylo`: the scripted Mac's thread ends with lines your Sylo sent, tagged as a lab Sylo's are (./data/devMac.ts)
    sylo: flags.includes("sylo"),
    // `_invisible`: the scripted Mac's thread ends with replies that are only invisible characters, then a real one (./data/devMac.ts)
    invisible: flags.includes("invisible"),
    // `_peers`: the scripted Mac's thread is a short one that other sessions wrote into, three messages in a row and one alone (./data/devMac.ts)
    peers: flags.includes("peers"),
    options: same && current ? current.options : wanted,
    host: flags.includes("away") ? "away" : flags.includes("back") ? "back" : undefined,
  };
  // `_m<name>`: the machine picker starts on the computer `host-<name>` (dev fixture)
  const preset = flags.find((f) => f.startsWith("m") && f.length > 1);
  if (preset !== undefined) pickMachine(`host-${preset.slice(1)}`);
  for (const l of listeners) l();
}

export function useScript(): Scenario | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current?.scenario,
  );
}

/** The troubles the scripted host was asked to have (`setScript`): none for a plain scenario. */
export function useScriptOptions(): FixtureOptions | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current?.options,
  );
}

/** Whether the address says the scripted computer is away (`_away`) or back (`_back`) now; none when it says neither. */
export function useScriptHost(): "away" | "back" | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current?.host,
  );
}

/** The scripted host was asked for the data plane too (`_v2`). */
export function useScriptPlane(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current?.plane === true,
  );
}

/** How many background tasks the scripted Mac's session runs (`_move`: the count the Move here sheet says). Read once, when the Mac is made. */
export function scriptTasks(): number {
  return current?.options.moves?.tasks ?? 0;
}

/** The scripted Mac was asked to stream a reply and settle it (`_bubble`, ./data/devMac.ts). Read once, when the Mac is made. */
export function scriptBubble(): boolean {
  return current?.bubble === true;
}

/** The scripted Mac's thread was asked to end with words your Sylo sent (`_sylo`). Read once, when the Mac is made. */
export function scriptSylo(): boolean {
  return current?.sylo === true;
}

/** The scripted Mac's thread was asked to be the one other sessions wrote into (`_peers`). Read once, when the Mac is made. */
export function scriptPeers(): boolean {
  return current?.peers === true;
}

/** The scripted Mac's thread was asked to end with replies of only invisible characters (`_invisible`). Read once, when the Mac is made. */
export function scriptInvisible(): boolean {
  return current?.invisible === true;
}
